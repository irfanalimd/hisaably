package api

import (
	"compress/gzip"
	"io"
	"net/http"
	"path"
	"strconv"
	"strings"
	"sync"
)

var gzipWriterPool = sync.Pool{
	New: func() any {
		w, _ := gzip.NewWriterLevel(io.Discard, gzip.DefaultCompression)
		return w
	},
}

// nonCompressibleExts lists file extensions that are already compressed or binary.
var nonCompressibleExts = map[string]struct{}{
	".png":   {},
	".jpg":   {},
	".jpeg":  {},
	".gif":   {},
	".webp":  {},
	".ico":   {},
	".avif":  {},
	".woff":  {},
	".woff2": {},
	".wasm":  {},
	".gz":    {},
	".br":    {},
	".zip":   {},
	".pdf":   {},
	".mp4":   {},
	".mp3":   {},
}

// withGzip transparently compresses eligible HTTP responses (HTML, JS, CSS, JSON, SVG, manifest)
// when the client advertises gzip support via Accept-Encoding.
func withGzip(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodHead ||
			r.Header.Get("Upgrade") != "" ||
			r.Header.Get("Range") != "" ||
			isBinaryPath(r.URL.Path) {
			next.ServeHTTP(w, r)
			return
		}

		addVaryAcceptEncoding(w.Header())

		if !acceptsGzip(r.Header.Get("Accept-Encoding")) {
			next.ServeHTTP(w, r)
			return
		}

		grw := &gzipResponseWriter{ResponseWriter: w}
		defer grw.Close()
		next.ServeHTTP(grw, r)
	})
}

type gzipResponseWriter struct {
	http.ResponseWriter
	gz            *gzip.Writer
	headerWritten bool
	compressing   bool
}

func (g *gzipResponseWriter) WriteHeader(status int) {
	if g.headerWritten {
		return
	}
	g.headerWritten = true

	h := g.Header()
	if status >= 100 && status < 200 || status == http.StatusNoContent || status == http.StatusNotModified {
		g.ResponseWriter.WriteHeader(status)
		return
	}
	if h.Get("Content-Encoding") != "" {
		g.ResponseWriter.WriteHeader(status)
		return
	}

	if isCompressibleContentType(h.Get("Content-Type")) {
		g.compressing = true
		h.Del("Content-Length")
		h.Set("Content-Encoding", "gzip")
		addVaryAcceptEncoding(h)

		gz := gzipWriterPool.Get().(*gzip.Writer)
		gz.Reset(g.ResponseWriter)
		g.gz = gz
	}

	g.ResponseWriter.WriteHeader(status)
}

func (g *gzipResponseWriter) Write(b []byte) (int, error) {
	if !g.headerWritten {
		if g.Header().Get("Content-Type") == "" {
			g.Header().Set("Content-Type", http.DetectContentType(b))
		}
		g.WriteHeader(http.StatusOK)
	}
	if g.compressing && g.gz != nil {
		return g.gz.Write(b)
	}
	return g.ResponseWriter.Write(b)
}

func (g *gzipResponseWriter) Flush() {
	if g.compressing && g.gz != nil {
		_ = g.gz.Flush()
	}
	if flusher, ok := g.ResponseWriter.(http.Flusher); ok {
		flusher.Flush()
	}
}

func (g *gzipResponseWriter) Unwrap() http.ResponseWriter {
	return g.ResponseWriter
}

func (g *gzipResponseWriter) Close() {
	if g.compressing && g.gz != nil {
		_ = g.gz.Close()
		g.gz.Reset(io.Discard)
		gzipWriterPool.Put(g.gz)
		g.gz = nil
	}
}

func isBinaryPath(urlPath string) bool {
	ext := strings.ToLower(path.Ext(urlPath))
	if ext == "" {
		return false
	}
	_, skip := nonCompressibleExts[ext]
	return skip
}

func isCompressibleContentType(contentType string) bool {
	if contentType == "" {
		return false
	}
	mediaType := strings.ToLower(strings.TrimSpace(strings.SplitN(contentType, ";", 2)[0]))
	if strings.HasPrefix(mediaType, "text/") {
		return true
	}
	switch mediaType {
	case "application/json",
		"application/javascript",
		"application/x-javascript",
		"image/svg+xml",
		"application/manifest+json",
		"application/xml":
		return true
	default:
		return false
	}
}

func acceptsGzip(header string) bool {
	if header == "" {
		return false
	}
	for _, part := range strings.Split(header, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		segments := strings.Split(part, ";")
		encoding := strings.ToLower(strings.TrimSpace(segments[0]))
		if encoding != "gzip" {
			continue
		}
		// Reject explicit q=0
		allowed := true
		for _, param := range segments[1:] {
			param = strings.TrimSpace(param)
			if strings.HasPrefix(strings.ToLower(param), "q=") {
				qVal := strings.TrimSpace(param[2:])
				if q, err := strconv.ParseFloat(qVal, 64); err == nil && q <= 0 {
					allowed = false
				}
			}
		}
		if allowed {
			return true
		}
	}
	return false
}

func addVaryAcceptEncoding(h http.Header) {
	for _, existing := range h.Values("Vary") {
		for _, token := range strings.Split(existing, ",") {
			if strings.EqualFold(strings.TrimSpace(token), "Accept-Encoding") {
				return
			}
		}
	}
	h.Add("Vary", "Accept-Encoding")
}
