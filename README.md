# Hisaably

A self-hosted, end-to-end encrypted personal finance ledger built to run inside a single Go binary, a PostgreSQL database, and a 2 GB VPS.

Most finance apps want your bank logins, ship your financial history to third-party aggregators, and charge a subscription to show you pie charts that double-count your credit card payments. Hisaably goes the other direction: you drop in your bank PDFs, brokerage CSVs, or payment screenshots, the browser parses and encrypts everything locally, and the server only ever sees opaque ciphertext.

No Plaid. No mandatory cloud APIs. No telemetry.

> Detailed product and schema specification: [`SPEC.md`](./SPEC.md)  
> Hard contributor and AI-agent guardrails: [`AGENTS.md`](./AGENTS.md)

---

## What It Looks Like

*All screenshots below are rendered from synthetic fixture data.*

### Cashflow Overview
Diverging monthly earnings vs. spending, fixed/variable allocation, institution net positions, and a single account/institution switcher.

![Hisaably Overview](docs/screenshots/overview.png)

### Investments & Live Market Tracking
Import a brokerage activity CSV once; open holdings stay in your encrypted vault and refresh live prices daily (only public ticker symbols leave the browser) for real-time portfolio value, XIRR, TWR, drawdown, S&P 500 (`SPY`) comparison, and holdings breakdowns.

![Hisaably Investments](docs/screenshots/investments.png)

### Ledger & Categorization
Instant search, period/direction/sort controls, one-click category moves, nested subcategories, split transactions, and automatic deduplication on re-upload.

![Hisaably Expenses](docs/screenshots/expenses.png)

### Net Worth & Liabilities
Combines checking/savings balances, live investment holdings + uninvested brokerage cash, credit cards, and amortizing car/personal loans into one reconciled number.

![Hisaably Net Worth](docs/screenshots/net-worth.png)

---

## Design Decisions & Invariants

If you are going to change code in this repository, read this section first. These are load-bearing invariants, not suggestions.

### 1. Zero-Knowledge Encryption Is Non-Negotiable
When a user signs in, the browser derives two independent 256-bit keys from their password via `PBKDF2-SHA256` (310,000 iterations):
- `authVerifier` — sent to the server and verified against a `bcrypt` hash.
- `KEK` — never leaves browser memory; unwraps a random 256-bit `DEK` (`AES-256-GCM`).

Every transaction, account, holding, rule, and preference is serialized into one JSON vault and encrypted with the `DEK` before `PUT /api/v1/vault`. The Go server persists ciphertext in PostgreSQL and mirrors encrypted snapshots (`vaults/<userId>.enc.json` plus daily `03:00 UTC` backups) to a **private** GitHub data repo. Even the server admin cannot read a vault.

- **Rule:** Never send plaintext transactions, balances, merchant names, share counts, or cost basis to the backend. The market quote proxy (`GET /api/v1/market/prices`) accepts public ticker symbols and a start date—nothing else.

### 2. Accounting Must Never Double-Count
Personal finance tools quietly lie when they treat every bank debit as spending:
- **Internal transfers** (`BofA Checking → Chase Checking`, `Checking → Savings`) are neutral.
- **Credit card payoffs** (`Checking → Robinhood Gold / Chase Sapphire`) are neutral; spending is recorded once on the card when the purchase happens.
- **Brokerage deposits** (`Checking → Robinhood Brokerage`) are tracked as asset reallocations into investments, not consumption.
- **Refunds** offset spending in their category instead of pretending you earned a paycheck.
- **Total Net Worth** equals bank cash + open holdings + uninvested brokerage cash − credit card balances − loans. Manual brokerage balances are ignored whenever that broker already has synced holdings/activities.

### 3. Parsers Are Local-First and Physically Separated by Region
Bank PDFs (`pdf.js`), CSVs, and payment screenshots (`tesseract.js`) parse client-side with zero required external APIs (optional server `pdftotext`/`tesseract` and BYO OpenAI exist strictly as fallbacks).

Because contributors add banks from different countries—specifically **India** (`SBI`, `ICICI`, `HDFC`, `Axis`, `Kotak`, UPI) alongside existing **US** accounts (`Bank of America`, `Chase`, `Robinhood`)—statement parsers are separated by region:

```text
web/src/lib/parsers/
├── bankParsers.ts          # Thin regional dispatcher
├── csvParser.ts            # Card & bank CSV dispatcher
├── brokerageCsvParser.ts   # Brokerage activity CSVs (Robinhood Brokerage + generic)
├── categorizer.ts          # Merchant rules, transfer/payoff guards, canonical hashes
├── shared/
│   └── statementUtils.ts   # Shared date/amount/line/draft utilities
└── regions/
    ├── us/                 # PROTECTED US parsers (BofA, Chase, US detection)
    └── in/                 # India extension zone (SBI, ICICI, HDFC, ...)
```

- **Rule:** Adding a bank or card for India or any other country must be strictly additive inside `regions/<country>/`. Do not modify `regions/us/`, weaken US detection precedence, mix `DD/MM` with `MM/DD` date parsing, or break `Robinhood Gold Card CSV` vs. `Robinhood Brokerage CSV` disambiguation.

### 4. Deduplication Is Automatic, Not a User Chore
Re-uploading overlapping monthly PDFs or a new Robinhood CSV after pending charges post must be idempotent. Occurrence-indexed hashes (`date|amount|currency|merchant|direction#occ`) preserve legitimate same-day identical charges (e.g., two `$2.40` transit taps or two `$500` deposits) while collapsing exact and drifted duplicates automatically in `web/src/lib/vault/dedup.ts`. Do not add manual "review duplicates" screens or noisy amber banners for normal automatic exclusions.

### 5. Small, Boring Infrastructure
The entire server compiles into a single static binary (`CGO_ENABLED=0`) with the Vite frontend embedded via `go:embed`. Zero external Go services, zero ORM magic, zero message queues. Go's standard library handles HTTP, gzip compression, PostgreSQL queries, GitHub backup sync, and the 15-minute cached Yahoo Finance chart proxy. Target footprint: 1–4 vCPU, 512 MB–2 GB RAM.

### 6. UI Restraint
Use tabular numerals (`tabular`) for every monetary figure, keep charts minimal and non-overlapping, bind every interactive SVG chart's `viewBox` width to `bind:clientWidth` with `svgEl.getScreenCTM().inverse()` for exact 1:1 hover alignment, and use `cursor-default` (never `cursor-crosshair`).

---

## Quick Start (Self-Hosting)

### Option A: Docker Compose (Recommended)

```bash
git clone https://github.com/irfanalimd/hisaably.git
cd hisaably
cp .env.example .env
# Edit .env: set POSTGRES_PASSWORD, SESSION_SECRET, and optionally GITHUB_SYNC_TOKEN
docker compose up -d --build
```

Open `http://<your-host>:8080`:
1. The first registered account becomes **Admin** (no invite code required).
2. Save the **One-Time Recovery Key** shown once after signup—without it or your password, your vault is mathematically unrecoverable.
3. Open **Settings** to generate invite codes for additional users and connect (or auto-create) your private encrypted GitHub backup repo.
4. On iOS Safari, use **Share → Add to Home Screen** for the full-screen PWA.

Generate an invite code from the CLI at any time:

```bash
docker compose exec hisaably /app/hisaably invite --note "Partner" --uses 1 --days 7
```

### Option B: Single Binary + systemd

```bash
cd web && npm ci && npm run build && cd ..
CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o bin/hisaably ./cmd/hisaably
DATABASE_URL="postgres://hisaably:pass@127.0.0.1:5432/hisaably?sslmode=disable" PORT=9480 ./bin/hisaably
```

Production unit and reverse proxy templates live in [`deploy/hisaably.service`](./deploy/hisaably.service) and [`deploy/Caddyfile.example`](./deploy/Caddyfile.example).

---

## Developing & Contributing

### Prerequisites
- **Go 1.24+**
- **Node.js 22+** & `npm`
- **PostgreSQL 15+**

### Clone, Run, and Iterate

```bash
git clone https://github.com/irfanalimd/hisaably.git
cd hisaably
cp .env.example .env          # configure DATABASE_URL, PORT, SESSION_SECRET

# Terminal 1 — Go API server
set -a && source .env && set +a
go run ./cmd/hisaably

# Terminal 2 — Svelte 5 / Vite dev server (proxies /api/* to Go)
cd web
npm ci
npm run dev
```

### Codebase Map

```text
cmd/hisaably/main.go               CLI entry point (server + `invite` subcommand)
internal/
  api/                            HTTP handlers, auth cookies, gzip middleware, tests
  auth/                           Session tokens & bcrypt verifier checks
  db/                             PostgreSQL schema & queries
  gitsync/                        Live + nightly 03:00 UTC encrypted GitHub mirror
  market/                         Stateless Yahoo v8 quote/history proxy (15m cache)
  ocr/                            Optional local pdftotext/tesseract fallback
  vault/                          Ciphertext blob CRUD with optimistic version checks
  web/                            go:embed static bundle (built from web/)
web/src/
  components/                     Shell, AccountSwitcher, NotificationBell, charts, drawers
  components/investments/         Portfolio SVG charts, heatmap, holdings table
  lib/crypto/                     PBKDF2 + AES-256-GCM E2EE & IndexedDB key cache
  lib/parsers/                    Unified Import pipeline, shared utils, regions/{us,in}/
  lib/vault/                      Reactive store, analytics, dedup, normalize, query engine
  modules/                        Overview, Expenses, Import, Subscriptions, Investments, Net Worth, Settings
```

### Adding a New Bank or Card Parser (e.g., Indian Banks)

1. Create a module under `web/src/lib/parsers/regions/in/<bank>.ts` (or `regions/<country>/` for a new country).
2. Add header-scoped detection in `web/src/lib/parsers/regions/in/detect.ts`, anchored to the first 1,000 characters (`headLower`) and/or `₹`/`INR`/`IFSC` signals so US statements can never cross-match.
3. Add a `DetectedDocumentKind` in `web/src/lib/parsers/types.ts` and a `case` in `web/src/lib/parsers/bankParsers.ts` (for CSVs, hook into `csvParser.ts` **after** the Robinhood Brokerage and Robinhood Gold Card checks).
4. Add unit tests using **synthetic, anonymized fixture text only**—never real statements.

### Do / Don't

**Do:**
- Read [`AGENTS.md`](./AGENTS.md) before modifying parsers, categorization, or vault normalization.
- Keep PRs focused on a single feature or bugfix with concise, factual PR descriptions.
- Keep `svelte-check` at **0 errors and 0 warnings**.
- Add unit tests for every parser edge case, accounting rule, or backend endpoint you introduce.
- Use synthetic/fake data in tests, fixtures, and screenshots.

**Don't:**
- **Never** commit real bank PDFs, CSV exports, personal transaction history, `.env`, or tokens—this repository is public.
- **Never** edit `web/src/lib/parsers/regions/us/` or loosen US detection/transfer/dedup rules while adding non-US banks.
- **Never** weaken or delete existing regression tests to make a change pass.
- **Never** introduce mandatory external APIs, heavy frontend charting libraries, or plaintext server storage of financial data.

### Verification Gate & Pushing a PR

Every PR must pass all four checks locally before pushing:

```bash
# 1. Typecheck & Svelte diagnostics (must be 0 errors, 0 warnings)
cd web && npm run check

# 2. Frontend unit tests (E2EE, US & India parsers, dedup, analytics, portfolio)
npm test

# 3. Production frontend bundle
npm run build && cd ..

# 4. Go backend tests & static binary compile
go test -count=1 ./...
CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o bin/hisaably ./cmd/hisaably
```

Standard PR flow:

```bash
git checkout -b feat/short-descriptive-name
# make changes, add tests, run all 4 verification checks above
git add -p
git commit -m "feat(scope): concise imperative summary"
git push -u origin feat/short-descriptive-name
gh pr create --fill
```

---

## License

Open source. Self-host it, fork it, keep your financial data yours.
