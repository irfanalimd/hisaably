package market

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	DefaultBaseURL       = "https://query1.finance.yahoo.com"
	DefaultCacheTTL      = 15 * time.Minute
	DefaultTimeout       = 12 * time.Second
	MaxSymbolsPerRequest = 50
	maxWorkers           = 6
	maxCacheEntries      = 500
	maxResponseBytes     = 4 << 20 // 4 MiB safety cap per Yahoo chart response
	defaultUserAgent     = "Mozilla/5.0 (compatible; Hisaably/1.0)"
)

var (
	ErrNoValidSymbols   = errors.New("at least one valid ticker symbol is required")
	ErrTooManySymbols   = errors.New("maximum 50 symbols allowed per request")
	ErrInvalidStartDate = errors.New("start must be formatted as YYYY-MM-DD")

	validSymbolRe   = regexp.MustCompile(`^[A-Z0-9][A-Z0-9.\-^=]{0,19}$`)
	shareClassDotRe = regexp.MustCompile(`^[A-Z0-9]+\.[A-Z]$`)
)

// PricePoint represents a daily close serialized as [YYYY-MM-DD, close].
type PricePoint struct {
	Date  string
	Close float64
}

func (p PricePoint) MarshalJSON() ([]byte, error) {
	return json.Marshal([2]any{p.Date, p.Close})
}

func (p *PricePoint) UnmarshalJSON(data []byte) error {
	var raw [2]json.RawMessage
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	if err := json.Unmarshal(raw[0], &p.Date); err != nil {
		return err
	}
	return json.Unmarshal(raw[1], &p.Close)
}

// SplitEvent represents a stock split serialized as [YYYY-MM-DD, ratio].
type SplitEvent struct {
	Date  string
	Ratio float64
}

func (s SplitEvent) MarshalJSON() ([]byte, error) {
	return json.Marshal([2]any{s.Date, s.Ratio})
}

func (s *SplitEvent) UnmarshalJSON(data []byte) error {
	var raw [2]json.RawMessage
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	if err := json.Unmarshal(raw[0], &s.Date); err != nil {
		return err
	}
	return json.Unmarshal(raw[1], &s.Ratio)
}

// Quote holds public market price history and latest quote metadata for a single ticker.
type Quote struct {
	Symbol        string       `json:"symbol"`
	Name          string       `json:"name"`
	Type          string       `json:"type"`
	Currency      string       `json:"currency,omitempty"`
	Price         float64      `json:"price"`
	PreviousClose float64      `json:"previousClose"`
	AsOf          string       `json:"asOf"`
	Series        []PricePoint `json:"series"`
	Splits        []SplitEvent `json:"splits"`
}

// Response is returned by GET /api/v1/market/prices.
type Response struct {
	FetchedAt time.Time        `json:"fetchedAt"`
	Quotes    map[string]Quote `json:"quotes"`
}

type cacheEntry struct {
	quote     Quote
	fetchedAt time.Time
	startDate string
}

// Option configures a market Service.
type Option func(*Service)

func WithBaseURL(baseURL string) Option {
	return func(s *Service) {
		if trimmed := strings.TrimRight(strings.TrimSpace(baseURL), "/"); trimmed != "" {
			s.baseURL = trimmed
		}
	}
}

func WithHTTPClient(client *http.Client) Option {
	return func(s *Service) {
		if client != nil {
			s.client = client
		}
	}
}

func WithCacheTTL(ttl time.Duration) Option {
	return func(s *Service) {
		if ttl > 0 {
			s.cacheTTL = ttl
		}
	}
}

func WithNowFunc(fn func() time.Time) Option {
	return func(s *Service) {
		if fn != nil {
			s.nowFn = fn
		}
	}
}

// Service fetches and caches public Yahoo Finance v8 daily chart series.
// It receives ONLY public ticker symbols and start dates — never user holdings or balances.
type Service struct {
	baseURL  string
	client   *http.Client
	cacheTTL time.Duration
	nowFn    func() time.Time

	mu    sync.RWMutex
	cache map[string]cacheEntry
}

func NewService(opts ...Option) *Service {
	s := &Service{
		baseURL: DefaultBaseURL,
		client: &http.Client{
			Timeout: DefaultTimeout,
		},
		cacheTTL: DefaultCacheTTL,
		nowFn:    time.Now,
		cache:    make(map[string]cacheEntry),
	}
	for _, opt := range opts {
		if opt != nil {
			opt(s)
		}
	}
	return s
}

// SanitizeSymbols trims, uppercases, deduplicates, and validates ticker symbols.
func SanitizeSymbols(raw []string) ([]string, error) {
	seen := make(map[string]struct{}, len(raw))
	out := make([]string, 0, len(raw))

	for _, item := range raw {
		for _, tok := range strings.Split(item, ",") {
			sym := strings.ToUpper(strings.TrimSpace(tok))
			if sym == "" {
				continue
			}
			if !validSymbolRe.MatchString(sym) {
				continue
			}
			if _, ok := seen[sym]; ok {
				continue
			}
			seen[sym] = struct{}{}
			out = append(out, sym)
			if len(out) > MaxSymbolsPerRequest {
				return nil, ErrTooManySymbols
			}
		}
	}

	if len(out) == 0 {
		return nil, ErrNoValidSymbols
	}
	return out, nil
}

// NormalizeYahooSymbol maps share-class dotted tickers like BRK.B -> BRK-B
// while keeping exchange suffixes like RELIANCE.NS or TCS.BO intact.
func NormalizeYahooSymbol(sym string) string {
	upper := strings.ToUpper(strings.TrimSpace(sym))
	if shareClassDotRe.MatchString(upper) {
		return strings.ReplaceAll(upper, ".", "-")
	}
	return upper
}

// FetchPrices retrieves public daily series and latest quotes for up to 50 tickers.
func (s *Service) FetchPrices(ctx context.Context, rawSymbols []string, startDate string, force bool) (*Response, error) {
	symbols, err := SanitizeSymbols(rawSymbols)
	if err != nil {
		return nil, err
	}

	now := s.nowFn().UTC()
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)

	var startTime time.Time
	trimmedStart := strings.TrimSpace(startDate)
	if trimmedStart == "" {
		startTime = today.AddDate(-1, 0, 0)
	} else {
		parsed, err := time.Parse("2006-01-02", trimmedStart)
		if err != nil {
			return nil, ErrInvalidStartDate
		}
		startTime = parsed.UTC()
	}

	minStart := time.Date(1970, 1, 1, 0, 0, 0, 0, time.UTC)
	if startTime.Before(minStart) {
		startTime = minStart
	}
	if startTime.After(today) {
		startTime = today
	}
	startISO := startTime.Format("2006-01-02")

	workers := maxWorkers
	if len(symbols) < workers {
		workers = len(symbols)
	}

	jobs := make(chan string, len(symbols))
	for _, sym := range symbols {
		jobs <- sym
	}
	close(jobs)

	var (
		wg     sync.WaitGroup
		resMu  sync.Mutex
		quotes = make(map[string]Quote, len(symbols))
	)

	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for sym := range jobs {
				if q, ok := s.fetchOne(ctx, sym, startTime, startISO, force); ok {
					resMu.Lock()
					quotes[sym] = q
					resMu.Unlock()
				}
			}
		}()
	}
	wg.Wait()

	return &Response{
		FetchedAt: now,
		Quotes:    quotes,
	}, nil
}

func (s *Service) fetchOne(
	ctx context.Context,
	canonicalSym string,
	startTime time.Time,
	startISO string,
	force bool,
) (Quote, bool) {
	now := s.nowFn().UTC()

	s.mu.RLock()
	cached, hasCached := s.cache[canonicalSym]
	s.mu.RUnlock()

	if hasCached && !force && now.Sub(cached.fetchedAt) < s.cacheTTL && cached.startDate <= startISO {
		return sliceQuoteForStart(cached.quote, startTime), true
	}

	fresh, err := s.fetchYahooChart(ctx, canonicalSym, startTime, now)
	if err == nil && len(fresh.Series) > 0 {
		s.putCache(canonicalSym, cacheEntry{
			quote:     fresh,
			fetchedAt: now,
			startDate: startISO,
		})
		return fresh, true
	}

	// Graceful stale-cache fallback if Yahoo is temporarily unreachable or rate-limited
	if hasCached && len(cached.quote.Series) > 0 {
		return sliceQuoteForStart(cached.quote, startTime), true
	}
	return Quote{}, false
}

func (s *Service) putCache(key string, entry cacheEntry) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if _, exists := s.cache[key]; !exists && len(s.cache) >= maxCacheEntries {
		var oldestKey string
		var oldestTime time.Time
		for k, v := range s.cache {
			if oldestKey == "" || v.fetchedAt.Before(oldestTime) {
				oldestKey = k
				oldestTime = v.fetchedAt
			}
		}
		if oldestKey != "" {
			delete(s.cache, oldestKey)
		}
	}
	s.cache[key] = entry
}

func sliceQuoteForStart(q Quote, startTime time.Time) Quote {
	cutoff := startTime.AddDate(0, 0, -10).Format("2006-01-02")
	out := q
	out.Series = make([]PricePoint, 0, len(q.Series))
	for _, pt := range q.Series {
		if pt.Date >= cutoff {
			out.Series = append(out.Series, pt)
		}
	}
	if len(out.Series) == 0 && len(q.Series) > 0 {
		out.Series = append(out.Series, q.Series[len(q.Series)-1])
	}
	if len(q.Splits) > 0 {
		out.Splits = append([]SplitEvent(nil), q.Splits...)
	} else {
		out.Splits = []SplitEvent{}
	}
	return out
}

type yahooChartResponse struct {
	Chart struct {
		Result []struct {
			Meta struct {
				LongName                   string  `json:"longName"`
				ShortName                  string  `json:"shortName"`
				InstrumentType             string  `json:"instrumentType"`
				Currency                   string  `json:"currency"`
				GMTOffset                  *int64  `json:"gmtoffset"`
				RegularMarketPrice         float64 `json:"regularMarketPrice"`
				RegularMarketTime          int64   `json:"regularMarketTime"`
				RegularMarketPreviousClose float64 `json:"regularMarketPreviousClose"`
				PreviousClose              float64 `json:"previousClose"`
				ChartPreviousClose         float64 `json:"chartPreviousClose"`
			} `json:"meta"`
			Timestamp  []int64 `json:"timestamp"`
			Indicators struct {
				Quote []struct {
					Close []*float64 `json:"close"`
				} `json:"quote"`
			} `json:"indicators"`
			Events struct {
				Splits map[string]struct {
					Date        int64   `json:"date"`
					Numerator   float64 `json:"numerator"`
					Denominator float64 `json:"denominator"`
				} `json:"splits"`
			} `json:"events"`
		} `json:"result"`
		Error any `json:"error"`
	} `json:"chart"`
}

func (s *Service) fetchYahooChart(
	ctx context.Context,
	canonicalSym string,
	startTime time.Time,
	now time.Time,
) (Quote, error) {
	yahooSym := NormalizeYahooSymbol(canonicalSym)
	p1 := startTime.AddDate(0, 0, -10).Unix()
	if p1 < 0 {
		p1 = 0
	}
	p2 := now.Unix() + 86400

	endpoint := fmt.Sprintf(
		"%s/v8/finance/chart/%s?period1=%d&period2=%d&interval=1d&events=split",
		s.baseURL,
		url.PathEscape(yahooSym),
		p1,
		p2,
	)

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return Quote{}, err
	}
	req.Header.Set("User-Agent", defaultUserAgent)
	req.Header.Set("Accept", "application/json")

	resp, err := s.client.Do(req)
	if err != nil {
		return Quote{}, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return Quote{}, fmt.Errorf("yahoo finance returned status %d", resp.StatusCode)
	}

	body, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes))
	if err != nil {
		return Quote{}, err
	}

	var raw yahooChartResponse
	if err := json.Unmarshal(body, &raw); err != nil {
		return Quote{}, err
	}
	if len(raw.Chart.Result) == 0 {
		return Quote{}, errors.New("empty chart result")
	}

	res := raw.Chart.Result[0]
	meta := res.Meta

	var gmtOffset int64 = -18000
	if meta.GMTOffset != nil {
		gmtOffset = *meta.GMTOffset
	}

	var closes []*float64
	if len(res.Indicators.Quote) > 0 {
		closes = res.Indicators.Quote[0].Close
	}

	n := len(res.Timestamp)
	if len(closes) < n {
		n = len(closes)
	}

	series := make([]PricePoint, 0, n+1)
	for i := 0; i < n; i++ {
		if closes[i] == nil {
			continue
		}
		c := *closes[i]
		if math.IsNaN(c) || math.IsInf(c, 0) || c <= 0 {
			continue
		}
		day := time.Unix(res.Timestamp[i]+gmtOffset, 0).UTC().Format("2006-01-02")
		val := round4(c)
		if len(series) > 0 && series[len(series)-1].Date == day {
			series[len(series)-1].Close = val
		} else {
			series = append(series, PricePoint{Date: day, Close: val})
		}
	}

	live := meta.RegularMarketPrice
	if !math.IsNaN(live) && !math.IsInf(live, 0) && live > 0 {
		liveVal := round4(live)
		liveDay := now.Format("2006-01-02")
		if meta.RegularMarketTime > 0 {
			liveDay = time.Unix(meta.RegularMarketTime+gmtOffset, 0).UTC().Format("2006-01-02")
		}
		if len(series) == 0 {
			series = append(series, PricePoint{Date: liveDay, Close: liveVal})
		} else if liveDay > series[len(series)-1].Date {
			series = append(series, PricePoint{Date: liveDay, Close: liveVal})
		} else if liveDay == series[len(series)-1].Date {
			series[len(series)-1].Close = liveVal
		}
	}

	if len(series) == 0 {
		return Quote{}, errors.New("no usable price points")
	}

	price := series[len(series)-1].Close
	if !math.IsNaN(live) && !math.IsInf(live, 0) && live > 0 {
		price = round4(live)
	}

	// Determine true previous trading-day close (avoiding ChartPreviousClose from period1 unless no series history)
	prevClose := price
	switch {
	case meta.RegularMarketPreviousClose > 0 && !math.IsNaN(meta.RegularMarketPreviousClose):
		prevClose = round4(meta.RegularMarketPreviousClose)
	case len(series) >= 2:
		prevClose = series[len(series)-2].Close
	case meta.PreviousClose > 0 && !math.IsNaN(meta.PreviousClose):
		prevClose = round4(meta.PreviousClose)
	case meta.ChartPreviousClose > 0 && !math.IsNaN(meta.ChartPreviousClose):
		prevClose = round4(meta.ChartPreviousClose)
	}

	splits := make([]SplitEvent, 0, len(res.Events.Splits))
	for _, sp := range res.Events.Splits {
		if sp.Denominator <= 0 || sp.Numerator <= 0 {
			continue
		}
		day := time.Unix(sp.Date+gmtOffset, 0).UTC().Format("2006-01-02")
		splits = append(splits, SplitEvent{
			Date:  day,
			Ratio: round6(sp.Numerator / sp.Denominator),
		})
	}
	sort.Slice(splits, func(i, j int) bool {
		return splits[i].Date < splits[j].Date
	})

	name := strings.TrimSpace(meta.LongName)
	if name == "" {
		name = strings.TrimSpace(meta.ShortName)
	}
	if name == "" {
		name = canonicalSym
	}

	instType := strings.TrimSpace(meta.InstrumentType)
	if instType == "" {
		instType = "EQUITY"
	}

	return Quote{
		Symbol:        canonicalSym,
		Name:          name,
		Type:          instType,
		Currency:      strings.ToUpper(strings.TrimSpace(meta.Currency)),
		Price:         price,
		PreviousClose: prevClose,
		AsOf:          series[len(series)-1].Date,
		Series:        series,
		Splits:        splits,
	}, nil
}

func round4(v float64) float64 {
	return math.Round(v*10000) / 10000
}

func round6(v float64) float64 {
	return math.Round(v*1000000) / 1000000
}
