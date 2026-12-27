package market

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestSanitizeAndNormalizeSymbols(t *testing.T) {
	got, err := SanitizeSymbols([]string{" aapl, voo , spy ", "AAPL", "brk.b", "BTC-USD", "RELIANCE.NS", "bad$sym", "../etc/passwd"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	want := []string{"AAPL", "VOO", "SPY", "BRK.B", "BTC-USD", "RELIANCE.NS"}
	if strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("SanitizeSymbols = %v, want %v", got, want)
	}

	if _, err := SanitizeSymbols([]string{"", "!!!", "../bad"}); !errors.Is(err, ErrNoValidSymbols) {
		t.Fatalf("expected ErrNoValidSymbols, got %v", err)
	}

	many := make([]string, 51)
	for i := range many {
		many[i] = fmt.Sprintf("SYM%d", i)
	}
	if _, err := SanitizeSymbols(many); !errors.Is(err, ErrTooManySymbols) {
		t.Fatalf("expected ErrTooManySymbols, got %v", err)
	}

	normCases := map[string]string{
		"BRK.B":       "BRK-B",
		"bf.a":        "BF-A",
		"RELIANCE.NS": "RELIANCE.NS",
		"TCS.BO":      "TCS.BO",
		"BTC-USD":     "BTC-USD",
		"^GSPC":       "^GSPC",
	}
	for in, expected := range normCases {
		if actual := NormalizeYahooSymbol(in); actual != expected {
			t.Fatalf("NormalizeYahooSymbol(%q) = %q, want %q", in, actual, expected)
		}
	}
}

func TestFetchPricesParsingSplitsLiveAndCache(t *testing.T) {
	var hits atomic.Int32
	var shouldFail atomic.Bool

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		if shouldFail.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		if !strings.HasPrefix(r.URL.Path, "/v8/finance/chart/") {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		sym := strings.TrimPrefix(r.URL.Path, "/v8/finance/chart/")
		w.Header().Set("Content-Type", "application/json")

		switch sym {
		case "NVDA":
			// Two historical closes + newer live regularMarketPrice + 10:1 split event
			payload := `{
				"chart": {
					"result": [{
						"meta": {
							"longName": "NVIDIA Corporation",
							"instrumentType": "EQUITY",
							"currency": "USD",
							"gmtoffset": -18000,
							"regularMarketPrice": 142.5,
							"regularMarketTime": 1735920000,
							"chartPreviousClose": 50.0
						},
						"timestamp": [1735750800, 1735837200],
						"indicators": {
							"quote": [{
								"close": [135.25, 138.0]
							}]
						},
						"events": {
							"splits": {
								"1718026200": {
									"date": 1718026200,
									"numerator": 10,
									"denominator": 1
								}
							}
						}
					}]
				}
			}`
			_, _ = w.Write([]byte(payload))
		case "BRK-B":
			payload := `{
				"chart": {
					"result": [{
						"meta": {
							"shortName": "Berkshire Hathaway Inc.",
							"instrumentType": "EQUITY",
							"currency": "USD",
							"gmtoffset": -18000,
							"regularMarketPrice": 460.0,
							"regularMarketTime": 1735837200
						},
						"timestamp": [1735750800, 1735837200],
						"indicators": {
							"quote": [{
								"close": [455.0, 458.2]
							}]
						}
					}]
				}
			}`
			_, _ = w.Write([]byte(payload))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	now := time.Date(2025, 1, 4, 15, 0, 0, 0, time.UTC)
	svc := NewService(
		WithBaseURL(srv.URL),
		WithCacheTTL(15*time.Minute),
		WithNowFunc(func() time.Time { return now }),
	)

	// 1. Initial fetch: NVDA, BRK.B (mapped to BRK-B), and UNKNOWN (omitted gracefully)
	resp, err := svc.FetchPrices(context.Background(), []string{"NVDA", "BRK.B", "UNKNOWN"}, "2024-06-01", false)
	if err != nil {
		t.Fatalf("FetchPrices failed: %v", err)
	}
	if len(resp.Quotes) != 2 {
		t.Fatalf("expected 2 quotes, got %d (%+v)", len(resp.Quotes), resp.Quotes)
	}

	nvda := resp.Quotes["NVDA"]
	if nvda.Name != "NVIDIA Corporation" || nvda.Type != "EQUITY" || nvda.Currency != "USD" {
		t.Fatalf("unexpected NVDA metadata: %+v", nvda)
	}
	if nvda.Price != 142.5 {
		t.Fatalf("expected live price 142.5, got %v", nvda.Price)
	}
	// Previous close must be 138.0 (second-to-last trading day), NOT chartPreviousClose (50.0)
	if nvda.PreviousClose != 138.0 {
		t.Fatalf("expected previousClose 138.0, got %v", nvda.PreviousClose)
	}
	if len(nvda.Series) != 3 {
		t.Fatalf("expected 3 series points (2 bars + 1 newer live day), got %d: %+v", len(nvda.Series), nvda.Series)
	}
	if len(nvda.Splits) != 1 || nvda.Splits[0].Ratio != 10 {
		t.Fatalf("expected 10:1 split, got %+v", nvda.Splits)
	}

	// BRK.B should be keyed under canonical BRK.B with live price updating same-day close
	brk := resp.Quotes["BRK.B"]
	if brk.Symbol != "BRK.B" || brk.Price != 460.0 || brk.PreviousClose != 455.0 {
		t.Fatalf("unexpected BRK.B quote: %+v", brk)
	}
	if brk.Series[len(brk.Series)-1].Close != 460.0 {
		t.Fatalf("expected same-day live price to update final close, got %+v", brk.Series)
	}

	// Verify wire JSON format of series and splits ([date, num])
	rawJSON, err := json.Marshal(resp)
	if err != nil {
		t.Fatalf("marshal response: %v", err)
	}
	if !strings.Contains(string(rawJSON), `["2024-06-10",10]`) {
		t.Fatalf("expected split JSON tuple in wire output, got %s", string(rawJSON))
	}

	firstHits := hits.Load()

	// 2. Cache hit within TTL (same or later start date) should NOT hit upstream
	now = now.Add(5 * time.Minute)
	if _, err := svc.FetchPrices(context.Background(), []string{"NVDA", "BRK.B"}, "2024-07-01", false); err != nil {
		t.Fatalf("cached FetchPrices failed: %v", err)
	}
	if hits.Load() != firstHits {
		t.Fatalf("expected cache hit with 0 new upstream calls, got %d -> %d", firstHits, hits.Load())
	}

	// 3. Force refresh bypasses TTL
	if _, err := svc.FetchPrices(context.Background(), []string{"NVDA"}, "2024-07-01", true); err != nil {
		t.Fatalf("forced FetchPrices failed: %v", err)
	}
	if hits.Load() != firstHits+1 {
		t.Fatalf("expected 1 new upstream hit on force=true, got %d", hits.Load()-firstHits)
	}

	// 4. Stale cache fallback when TTL expires and upstream returns 503
	now = now.Add(30 * time.Minute)
	shouldFail.Store(true)
	staleResp, err := svc.FetchPrices(context.Background(), []string{"NVDA"}, "2024-07-01", false)
	if err != nil {
		t.Fatalf("stale fallback failed: %v", err)
	}
	if staleResp.Quotes["NVDA"].Price != 142.5 {
		t.Fatalf("expected stale cached NVDA price 142.5, got %+v", staleResp.Quotes["NVDA"])
	}
}

func TestInvalidStartDateRejected(t *testing.T) {
	svc := NewService()
	if _, err := svc.FetchPrices(context.Background(), []string{"AAPL"}, "not-a-date", false); !errors.Is(err, ErrInvalidStartDate) {
		t.Fatalf("expected ErrInvalidStartDate, got %v", err)
	}
}
