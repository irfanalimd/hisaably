# Hisaably

Hisaably is a self-hosted, end-to-end encrypted personal finance ledger built to run inside a single Go binary, a PostgreSQL database, and a 2 GB VPS.

Most finance apps ask for your bank password, ship your transaction history to third-party data brokers, and charge a monthly fee for charts that count your credit card payments twice. Hisaably works the other way around. You drop in the bank PDFs, brokerage CSVs, or payment screenshots you already download, your browser parses and locks everything before it leaves your device, and the server only ever stores unreadable ciphertext.

There is no Plaid integration, no required cloud API, and no telemetry.

For the full product and schema specification, read [`SPEC.md`](./SPEC.md). For contributor and AI-agent guardrails, read [`AGENTS.md`](./AGENTS.md).

## What it looks like

*All screenshots below are rendered from synthetic fixture data.*

### Cashflow overview

Track monthly earnings against spending, fixed versus variable allocation, net positions across institutions, and a single account or institution switcher.

![Hisaably overview](docs/screenshots/overview.png)

### Investments and live market tracking

Import a brokerage activity CSV once. Open holdings stay in your encrypted vault and refresh daily market prices, sending only public ticker symbols from your browser to calculate live portfolio value, XIRR, TWR, drawdown, S&P 500 `SPY` comparison, and holdings breakdowns.

![Hisaably investments](docs/screenshots/investments.png)

### Ledger and categorization

Search your ledger, filter by period or direction, move transactions between categories and nested subcategories in one click, split multi-part purchases, and rely on automatic deduplication whenever you re-upload statements.

![Hisaably expenses](docs/screenshots/expenses.png)

### Net worth and liabilities

Combine checking and savings balances, live investment holdings plus uninvested brokerage cash, credit card balances, and amortizing car or personal loans into one reconciled total.

![Hisaably net worth](docs/screenshots/net-worth.png)

## Design decisions and invariants

Read this section before changing code in this repository. These six rules are load-bearing invariants, not suggestions.

### 1. Zero-knowledge encryption is non-negotiable

Think of Hisaably like locking your financial notebook inside a safe and handing only the locked box to a storage clerk. The clerk keeps the box safe and backs it up, but never sees the combination and cannot open a single page.

When a user signs in, the browser derives two independent 256-bit keys from their password using `PBKDF2-SHA256` at 310,000 iterations.

- **Authentication verifier.** The client sends `authVerifier` to the server, which checks it against a stored `bcrypt` hash.
- **Key encryption key.** The `KEK` never leaves browser memory and unwraps a random 256-bit `DEK` using `AES-256-GCM`.

Every transaction, account, holding, rule, and preference is serialized into one JSON vault and encrypted with the `DEK` before the client uploads it via `PUT /api/v1/vault`. The Go server stores ciphertext in PostgreSQL and mirrors encrypted snapshots at `vaults/<userId>.enc.json`, plus nightly `03:00 UTC` backups, to a private GitHub data repository. Even the server administrator cannot read a vault.

Never send plaintext transactions, balances, merchant names, share counts, or cost basis to the backend. The market quote proxy at `GET /api/v1/market/prices` accepts only public ticker symbols and a start date.

### 2. Accounting must never double-count

Many finance apps quietly inflate your spending because they treat every bank debit as a purchase. If you buy $80 of groceries on a credit card and pay the $80 card bill from checking a week later, a naive app reports $160 spent when only $80 left your budget.

Hisaably enforces five accounting rules to prevent double-counting.

- **Internal transfers.** Moving money between your own bank accounts, such as from `BofA Checking` to `Chase Checking` or from `Checking` to `Savings`, stays neutral.
- **Credit card payoffs.** Paying a card balance, such as from `Checking` to `Robinhood Gold` or `Chase Sapphire`, stays neutral because spending was already recorded on the card when you bought the item.
- **Brokerage deposits.** Moving cash from `Checking` to `Robinhood Brokerage` is tracked as an asset reallocation into investments rather than consumption.
- **Refunds.** Returned purchases offset spending in their category instead of pretending you earned extra income.
- **Total Net Worth formula.** Total Net Worth equals bank cash plus open holdings plus uninvested brokerage cash minus credit card balances minus loans. Manual brokerage balances are ignored whenever that broker already has synced holdings or activities.

### 3. Parsers are local-first and separated by region

Bank PDFs via `pdf.js`, CSV exports, and payment screenshots via `tesseract.js` parse directly in your browser without required external APIs. Optional server-side `pdftotext` or `tesseract` extraction and BYO OpenAI exist strictly as fallbacks.

Contributors add banks from different countries, including Indian banks and payment rails such as `SBI`, `ICICI`, `HDFC`, `Axis`, `Kotak`, and UPI, alongside existing US accounts at `Bank of America`, `Chase`, and `Robinhood`. To keep regional logic isolated, statement parsers live in separate regional directories.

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

Adding a bank or card for India or any other country must stay strictly additive inside `regions/<country>/`. Do not modify `regions/us/`, weaken US detection precedence, mix `DD/MM` with `MM/DD` date parsing, or break disambiguation between `Robinhood Gold Card CSV` and `Robinhood Brokerage CSV`.

### 4. Deduplication is automatic, not a user chore

Re-uploading overlapping monthly PDFs or a fresh Robinhood CSV after pending charges post must stay idempotent. Occurrence-indexed hashes formatted as `date|amount|currency|merchant|direction#occ` in `web/src/lib/vault/dedup.ts` keep legitimate same-day identical charges, such as two `$2.40` transit taps or two `$500` deposits, while collapsing exact and drifted duplicates automatically. Do not add manual duplicate-review screens or noisy amber banners for normal automatic exclusions.

### 5. Small, boring infrastructure

The entire server compiles into a single static binary with `CGO_ENABLED=0` and embeds the Vite frontend via `go:embed`. There are no external Go services, no ORM layers, and no message queues. Go's standard library handles HTTP routing, gzip compression, PostgreSQL queries, GitHub backup sync, and the 15-minute cached Yahoo Finance chart proxy. The target server footprint is 1 to 4 vCPUs and 512 MB to 2 GB of RAM.

### 6. UI restraint

Use tabular numerals via `tabular` for every monetary figure, keep charts minimal and non-overlapping, bind every interactive SVG chart's `viewBox` width to `bind:clientWidth` with `svgEl.getScreenCTM().inverse()` for exact 1:1 hover alignment, and use `cursor-default` rather than `cursor-crosshair`.

## Self-hosting quick start

### Option A, Docker Compose

Docker Compose is the recommended way to run Hisaably in production.

```bash
git clone https://github.com/irfanalimd/hisaably.git
cd hisaably
cp .env.example .env
# Edit .env: set POSTGRES_PASSWORD, SESSION_SECRET, and optionally GITHUB_SYNC_TOKEN
docker compose up -d --build
```

Open `http://<your-host>:9480`, or the port you configured for `PORT` in `.env`, and complete initial setup.

1. Register the first account, which becomes **Admin** without requiring an invite code.
2. Save the **One-Time Recovery Key** shown once after signup. Without that key or your password, your encrypted vault cannot be recovered.
3. Open **Settings** to generate invite codes for additional users and connect or auto-create your private encrypted GitHub backup repository.
4. On iOS Safari, open **Share** and choose **Add to Home Screen** for the full-screen PWA.

Generate an invite code from the CLI at any time.

```bash
docker compose exec hisaably /app/hisaably invite --note "Partner" --uses 1 --days 7
```

### Option B, single binary and systemd

Build the frontend bundle and static Go binary directly if you prefer running outside containers.

```bash
cd web && npm ci && npm run build && cd ..
CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o bin/hisaably ./cmd/hisaably
DATABASE_URL="postgres://hisaably:pass@127.0.0.1:5432/hisaably?sslmode=disable" PORT=9480 ./bin/hisaably
```

Production systemd unit and reverse proxy templates live in [`deploy/hisaably.service`](./deploy/hisaably.service) and [`deploy/Caddyfile.example`](./deploy/Caddyfile.example).

## Developing and contributing

### Prerequisites

- **Go 1.24+**
- **Node.js 22+** and `npm`
- **PostgreSQL 15+**

### Clone, run, and iterate

```bash
git clone https://github.com/irfanalimd/hisaably.git
cd hisaably
cp .env.example .env          # configure DATABASE_URL, PORT, SESSION_SECRET

# Terminal 1: Go API server
set -a && source .env && set +a
go run ./cmd/hisaably

# Terminal 2: Svelte 5 / Vite dev server (proxies /api/* to Go)
cd web
npm ci
npm run dev
```

### Codebase map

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

### Adding a new bank or card parser

1. Create a regional parser module under `web/src/lib/parsers/regions/in/<bank>.ts`, or under `regions/<country>/` for a new country.
2. Add header-scoped detection in `web/src/lib/parsers/regions/in/detect.ts`, anchored to the first 1,000 characters in `headLower` and `₹`, `INR`, or `IFSC` signals so US statements can never cross-match.
3. Add a `DetectedDocumentKind` entry in `web/src/lib/parsers/types.ts` and a `case` branch in `web/src/lib/parsers/bankParsers.ts`. For CSV formats, hook into `csvParser.ts` after the Robinhood Brokerage and Robinhood Gold Card checks.
4. Add unit tests using synthetic, anonymized fixture text only, never real bank statements.

### What to do and what to avoid

Follow these rules on every pull request.

- **Read `AGENTS.md` first.** Check [`AGENTS.md`](./AGENTS.md) before modifying parsers, categorization, or vault normalization.
- **Keep pull requests focused.** Target one feature or bugfix per PR with a concise, factual description.
- **Keep diagnostics clean.** Maintain `svelte-check` at 0 errors and 0 warnings.
- **Test every edge case.** Add unit tests for every parser edge case, accounting rule, or backend endpoint you introduce.
- **Use fake data everywhere.** Use synthetic fixture data in tests, fixtures, and screenshots.
- **Never commit secrets or personal records.** This repository is public, so never commit real bank PDFs, CSV exports, personal transaction history, `.env`, or tokens.
- **Never touch US parsers for non-US banks.** Do not edit `web/src/lib/parsers/regions/us/` or loosen US detection, transfer, or deduplication rules while adding non-US banks.
- **Never weaken existing tests.** Do not delete or relax regression tests to make a change pass.
- **Never break privacy or simplicity.** Do not introduce mandatory external APIs, heavy frontend charting libraries, or plaintext server storage of financial data.

### Verification gate

Every PR must pass all four checks locally before pushing.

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

### Standard PR flow

```bash
git checkout -b feat/short-descriptive-name
# make changes, add tests, run all 4 verification checks above
git add -p
git commit -m "feat(scope): concise imperative summary"
git push -u origin feat/short-descriptive-name
gh pr create --fill
```

## License

Open source. Self-host it, fork it, and keep your financial data yours.
