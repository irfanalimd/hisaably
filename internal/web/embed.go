package web

import (
	"crypto/sha256"
	"embed"
	"fmt"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strings"
)

//go:embed all:dist
var distFS embed.FS

func init() {
	// Ensure modern JS module workers and PWA manifests always serve standard MIME types
	// (valid ES module worker execution in Safari + gzip eligibility in middleware).
	_ = mime.AddExtensionType(".mjs", "text/javascript; charset=utf-8")
	_ = mime.AddExtensionType(".webmanifest", "application/manifest+json; charset=utf-8")
}

type cachedAsset struct {
	data        []byte
	etag        string
	contentType string
}

func loadCachedAsset(sub fs.FS, name, contentType string) (cachedAsset, bool) {
	data, err := fs.ReadFile(sub, name)
	if err != nil {
		return cachedAsset{}, false
	}
	sum := sha256.Sum256(data)
	return cachedAsset{
		data:        data,
		etag:        fmt.Sprintf(`"%x"`, sum[:16]),
		contentType: contentType,
	}, true
}

func etagMatches(ifNoneMatch, etag string) bool {
	if ifNoneMatch == "" || etag == "" {
		return false
	}
	for _, candidate := range strings.Split(ifNoneMatch, ",") {
		tag := strings.TrimSpace(candidate)
		if tag == "*" {
			return true
		}
		tag = strings.TrimPrefix(tag, "W/")
		if tag == etag {
			return true
		}
	}
	return false
}

func serveCachedAsset(w http.ResponseWriter, r *http.Request, asset cachedAsset) {
	w.Header().Set("Content-Type", asset.contentType)
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("ETag", asset.etag)
	if etagMatches(r.Header.Get("If-None-Match"), asset.etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	if r.Method == http.MethodHead {
		w.Header().Set("Content-Length", fmt.Sprintf("%d", len(asset.data)))
		w.WriteHeader(http.StatusOK)
		return
	}
	_, _ = w.Write(asset.data)
}

func Handler() http.Handler {
	sub, err := fs.Sub(distFS, "dist")
	if err != nil {
		panic(err)
	}
	fileServer := http.FileServer(http.FS(sub))

	// Precompute startup SHA-256 ETags for non-hashed embedded shell assets.
	cached := map[string]cachedAsset{}
	for _, entry := range []struct {
		name        string
		contentType string
	}{
		{"index.html", "text/html; charset=utf-8"},
		{"manifest.webmanifest", "application/manifest+json; charset=utf-8"},
		{"icon.svg", "image/svg+xml"},
	} {
		if asset, ok := loadCachedAsset(sub, entry.name, entry.contentType); ok {
			cached[entry.name] = asset
		}
	}

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cleanPath := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
		if cleanPath == "" || cleanPath == "." {
			cleanPath = "index.html"
		}

		if asset, ok := cached[cleanPath]; ok {
			serveCachedAsset(w, r, asset)
			return
		}

		// Serve static asset if it exists in embedded dist
		if f, err := sub.Open(cleanPath); err == nil {
			_ = f.Close()
			if strings.HasPrefix(cleanPath, "assets/") {
				w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			} else {
				w.Header().Set("Cache-Control", "no-cache")
			}
			// Explicitly enforce standard MIME types for .mjs workers and .webmanifest
			// regardless of host OS mime.types configuration.
			switch strings.ToLower(path.Ext(cleanPath)) {
			case ".mjs":
				w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
			case ".webmanifest":
				w.Header().Set("Content-Type", "application/manifest+json; charset=utf-8")
			}
			fileServer.ServeHTTP(w, r)
			return
		}

		// Fallback to index.html for client-side SPA routes
		if indexAsset, ok := cached["index.html"]; ok {
			serveCachedAsset(w, r, indexAsset)
			return
		}
		http.Error(w, "Hisaably frontend not built yet. Run npm run build in ./web", http.StatusServiceUnavailable)
	})
}
