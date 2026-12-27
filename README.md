# Hisably

Spreadsheet-grade flexibility without spreadsheet friction — a fast, modular, **end-to-end encrypted** personal finance hub for desktop and iOS (PWA), built to self-host effortlessly on a modest VPS.

> Living Product & Architecture Specification: see [`SPEC.md`](./SPEC.md)

---

## Why Hisably

- **Your Structure, Zero Rigid Templates:** Create custom categories and nested subcategories (e.g., `Beverages → Coffee`, `Food → Dining Out`, `Entertainment`), set planned monthly targets, move expenses in one tap or bulk-move with `Shift+Click`, and cross-tag the same expense across multiple buckets without ever skewing charts.
- **Ask Your Vault (`⌘K`) — 100% On-Device:** Query your spending, categories, subscriptions, investments, and net worth in plain English locally in milliseconds with zero external API calls.
- **Zero-Knowledge End-to-End Encryption:** All financial records and optional API keys are encrypted client-side (`PBKDF2-SHA256` + `AES-256-GCM`) before syncing. Even the server admin cannot read any user's vault.
- **Invite-Only Multi-User + One-Time Recovery Keys:** First user initializes as Admin; every subsequent account requires an admin-generated invite code (`HSB-XXXX-XXXX`). Each user receives a one-time Recovery Key at signup to reset passwords without data loss.
- **Automatic Private GitHub Vault Sync:** Every vault update asynchronously pushes ciphertext-only snapshots (`vaults/<userId>.enc.json`) to a **private** GitHub data repository. On a fresh VPS, if the private repo does not exist yet, Hisably automatically creates it via GitHub API (or guides the admin in Settings).
- **Local-First Bank PDF, Investment PDF & Payment OCR Engine (No External API Required):**
  - **Bank Statements (PDF.js):** State Bank of India (SBI), ICICI Bank, Bank of America, Chase Bank, plus generic tabular fallback.
  - **Payment Screenshots (Tesseract.js WASM + `Cmd/Ctrl+V` clipboard paste):** Apple Pay, UPI, Google Pay (GPay), PhonePe, and Paytm.
  - **Investment PDFs (Auto-Detected):** Indian Mutual Fund CAS (CAMS/KFintech), Zerodha, Groww, Robinhood, Fidelity, Schwab, Vanguard.
  - **Optional Fallbacks:** Ephemeral in-memory server fallback (`pdftotext`/`tesseract`) for heavy batches, plus optional BYO **OpenAI API key** (stored encrypted inside your own vault) for tricky receipts or custom layouts.
- **INR (`₹`) & USD (`$`) Native:** Indian digit grouping (`₹1,24,500`), US formatting (`$1,245.00`), and unified conversion using your custom FX rate.
- **Customizable Time Windows:** Toggleable rolling windows (`7D`, `14D`, `30D`, `90D`, or custom N days), custom monthly billing cycle (e.g., `25th → 24th`), Year-to-Date (`YTD`), and Financial Year (`FY`).
- **Minimal, Non-Overlapping Charts:** Interactive scrubbable spend & net-worth curves plus a single non-overlapping primary bucket allocation bar with expandable subcategory drill-down.

---

## Quick Start (Docker Compose — Recommended)

Tuned for lightweight Ubuntu VPS hosting (runs comfortably on 1–4 vCPU, 1–2 GB RAM).

```bash
git clone https://github.com/irfanalimd/hisably.git
cd hisably
cp .env.example .env
# Edit .env: set POSTGRES_PASSWORD, SESSION_SECRET, and optionally GITHUB_SYNC_TOKEN
docker compose up -d --build
```

Open `http://<your-server>:8080`:
1. The **first user** who registers becomes the **Admin** (no invite code needed for bootstrap).
2. Save your **One-Time Recovery Key** immediately.
3. Open **Settings → Instance Admin** to generate invite codes and connect/auto-create your private encrypted GitHub vault repository.
4. On iOS Safari, tap **Share → Add to Home Screen** for the native PWA experience.

### Generate an Invite Code from the CLI

```bash
docker compose exec hisably /app/hisably invite --note "Friend" --uses 1 --days 7
```

---

## Single-Binary Build (Optional Bare-Metal + systemd)

```bash
# 1. Build frontend into internal/web/dist
cd web && npm install && npm run build && cd ..

# 2. Compile single Go binary with embedded UI
go build -trimpath -ldflags="-s -w" -o hisably ./cmd/hisably

# 3. Run against any PostgreSQL 15+ instance
DATABASE_URL="postgres://hisably:pass@localhost:5432/hisably?sslmode=disable" ./hisably
```

See [`deploy/hisably.service`](./deploy/hisably.service) for a hardened `systemd` unit (`MemoryMax=512M`, non-root user, strict filesystem sandboxing) and [`deploy/Caddyfile.example`](./deploy/Caddyfile.example) for a drop-in Caddy reverse proxy with automatic HTTPS (`127.0.0.1:9480`).

---

## Development & Tests

```bash
# Backend unit tests
go test ./...

# Frontend unit tests (E2EE, SBI/ICICI/BofA/Chase, Apple Pay/UPI OCR, Investments PDF, Analytics)
cd web && npm test && npm run check
```
