# Stage 1: Build Svelte 5 PWA
FROM node:22-alpine AS web-builder
WORKDIR /src/web
COPY web/package.json web/package-lock.json* ./
RUN npm ci --no-audit --no-fund || npm install --no-audit --no-fund
COPY web/ ./
RUN npm run build

# Stage 2: Build Go static binary with embedded SPA
FROM golang:1.24-alpine AS go-builder
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd/ ./cmd/
COPY internal/ ./internal/
COPY --from=web-builder /src/internal/web/dist ./internal/web/dist
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/hisaably ./cmd/hisaably

# Stage 3: Ultra-lightweight runtime (~20MB RAM idle) + optional ephemeral PDF/OCR fallback tools
FROM alpine:3.21
RUN apk add --no-cache ca-certificates tzdata poppler-utils tesseract-ocr tesseract-ocr-data-eng \
    && adduser -D -H -u 10001 hisaably
WORKDIR /app
COPY --from=go-builder /out/hisaably /app/hisaably
USER hisaably

ENV PORT=8080
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${PORT}/api/v1/health >/dev/null || exit 1

ENTRYPOINT ["/app/hisaably"]
