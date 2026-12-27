# Hisaably — Living Product & Architecture Specification

> **Status:** Active (Living Document)  
> **Repository:** [`irfanalimd/hisaably`](https://github.com/irfanalimd/hisaably) (Open Source)  
> **Encrypted Vault Sync Repo:** Private per-deployment GitHub repository (default: `<owner>/hisaably-data`)

---

## 1. Vision & Product Principles

**Hisaably** is a fast, lightweight, modular personal finance hub usable seamlessly across desktop browsers and iOS devices (installable PWA).

- **Design Bar:** Launch-grade restraint, typography, and motion inspired by Apple and Robinhood. High information density without clutter, strict tabular numerals (`tabular-nums`), crisp hairline borders, instant scannability, and zero "AI-slop" bloat.
- **Modular by Construction:** Core infrastructure (auth, end-to-end encryption, encrypted sync, navigation shell, ingestion studio, module registry) is cleanly separated from domain modules so new capabilities (financial or non-financial) plug in cleanly without rewriting core.
- **Zero-Knowledge Privacy:** All financial records are encrypted end-to-end on the user's device before transmission. Even the server administrator cannot read any user's transactions, balances, or investments.
- **Local-First & Low-Dependency:** PDF bank statements, investment PDFs, and payment screenshots parse deterministically without external APIs by default. Optional ephemeral server-side parsing handles heavy batches, and an optional user-supplied OpenAI API key (stored encrypted inside the user's own vault) provides an intelligent fallback when desired.
- **Lightweight Self-Hosting:** Engineered to run comfortably on modest VPS hardware (e.g., Ubuntu, 4 vCPU, 2 GB RAM) via Docker Compose or a single static binary + PostgreSQL.

---

## 2. Technology Stack

| Layer | Technology | Rationale |
| :--- | :--- | :--- |
| **Backend** | **Go 1.24** (`net/http`, `pgx/v5`) | Single static binary with embedded frontend (`go:embed`), ~15–30 MB RAM idle, sub-millisecond latency. |
| **Database** | **PostgreSQL 16 (Alpine)** | Rock-solid consistency, transactional vault versioning, tuned for low-memory VPS deployments. |
| **Frontend** | **Svelte 5 + TypeScript + Vite + Tailwind CSS v4** | Ultra-small runtime footprint, reactive without VDOM overhead, native-feeling desktop & iOS PWA. |
| **Encryption** | **Web Crypto API (`PBKDF2-SHA256` + `AES-256-GCM`)** | Built into every modern browser including iOS Safari; zero third-party crypto library dependencies. |
| **Local Ingestion** | **PDF.js + Tesseract.js (WASM)** | Runs directly in browser for strict E2EE and zero VPS CPU load; optional ephemeral server fallback via `pdftotext` / `tesseract`. |
| **Optional AI** | **BYO OpenAI API (Client-Direct / Vault-Stored Key)** | Opt-in fallback for complex/messy statements, receipts, or nuanced auto-bucketing. |
| **Vault Backup** | **Private GitHub Repository Sync** | Automatic push of each user's encrypted ciphertext vault (`vaults/<user_id>.enc.json`) with auto-creation/bootstrap when no private repo exists yet. |
| **Deployment** | **Docker Compose** (primary) & **Single Binary + systemd** | One-command reproducible self-hosting anywhere. |

---

## 3. Security, Auth & Zero-Knowledge E2EE

1. **Invite-Only Access:**
   - First-run setup creates the admin account (or via `HISAABLY_ADMIN_BOOTSTRAP_TOKEN` / first-user setup).
   - No open signup. Admins generate single-use or limited-use invite codes (`HSB-XXXX-XXXX`) from the Admin panel or CLI.
2. **Zero-Knowledge Key Hierarchy:**
   - At registration, the client generates a random 256-bit **Data Encryption Key (DEK)** and a random **Salt**.
   - From the user's password, the client derives two separate keys via `PBKDF2-SHA256` (310,000 iterations):
     - **Auth Verifier** → sent to the Go server, hashed with `bcrypt` for login authentication. The server never sees the raw password or vault key.
     - **Password KEK** → wraps the DEK locally with `AES-256-GCM`.
   - The client also generates a **One-Time Recovery Key** (formatted human-readable 24-character key) which derives a **Recovery KEK** to independently wrap the same DEK.
   - If the user forgets their password, the Recovery Key unwraps the DEK locally, re-wraps it under a new password, and updates the server auth verifier—without losing a single byte of data.
3. **Encrypted Storage & Private GitHub Data Repo:**
   - PostgreSQL stores only `ciphertext`, `iv`, `version`, and opaque metadata—never plaintext amounts, merchants, holdings, or notes.
   - Whenever a user's encrypted vault updates, the backend asynchronously commits `vaults/<user_id>.enc.json` to the deployment's **private GitHub data repository**.
   - **Auto-Bootstrap:** On startup or from Admin Settings, if a GitHub token (`GITHUB_SYNC_TOKEN`) is configured and the target private data repo does not exist yet, Hisaably automatically creates the private repository via GitHub API and initializes it. If no token is configured, the Admin UI guides the host to connect or create one.

---

## 4. Modular Architecture

Hisaably exposes a typed `HisaablyModule` registry on the frontend (`src/lib/modules/registry.ts`) paired with namespaced encrypted collections inside each user's vault:

- **Core Shell:** Auth, Unlock/Lock Vault, Recovery Key Manager, Encrypted Sync Engine (IndexedDB cache + optimistic versioned sync), Currency & Window Controls, Command/Import Studio, Theme Engine (Light/Dark), Admin Invite & Repo Sync Panel.
- **Module 1 — `overview` (Pulse):** Instant executive dashboard with interactive scrubbable spend curve, rolling/cycle/YTD toggle, non-overlapping primary bucket allocation bar with expandable subcategory drill-down, planned-vs-actual pacing, net worth snapshot, and recent activity.
- **Module 2 — `expenses` (Ledger, Categories & Subcategories):** High-speed searchable ledger with hierarchical **Categories & Subcategories** (e.g., `Food → Dining Out`, `Beverages → Coffee`, `Entertainment`, `Subscriptions`), **multi-bucket cross-tagging** (one expense can have 1 Primary category/subcategory + optional secondary buckets so it appears in both views without double-counting in charts), 1-click inline category/subcategory popover, Shift+Click bulk move bar, merchant bulk-apply toast, and a slide-over Category Manager (create/edit/recolor/set monthly targets/move all expenses from one bucket to another).
- **Module 3 — `subscriptions` (Recurring & Upcoming Bills):** Dedicated subscription bucket tracker showing monthly/annualized burn in INR & USD, upcoming 30-day bill timeline, renewal cadence, auto-detected recurring charges, and active/paused status.
- **Module 4 — `investments` (Portfolio):** Holdings table & asset allocation (Equities, Mutual Funds, ETFs, Bonds, Crypto, Cash), cost basis vs. market value, unrealized P&L, and **zero-config investment PDF auto-parsing** (CAS/CAMS/KFintech, Zerodha, Groww, Robinhood, Fidelity, Schwab, Vanguard, and generic brokerage statements).
- **Module 5 — `net-worth` (Wealth):** Assets (investments, bank accounts, cash, property) minus liabilities (credit cards, loans), interactive net worth trendline, INR/USD currency consolidation, and historical snapshots.
- **Module 6 — `ingest` (Smart Import Studio):** Drag-and-drop, file picker, iOS photo upload, or `Cmd+V` clipboard screenshot paste.
- **Core Tool — `Ask Hisaably (Cmd+K)`:** Plain-English ledger query bar (inspired by Treasury.sh) that answers spending, category/subcategory, subscription, and period-comparison questions 100% locally first, with optional BYO OpenAI enhancement.

### Chart & Accounting Invariant (Non-Overlapping)
- Keep charts minimal and high-signal (spend curve, primary allocation bar with subcategory drill-down, net worth curve).
- Every transaction has **one authoritative Primary Category/Subcategory (`bucketId`)** used exclusively by charts and totals so percentages always sum to 100% with **zero double-counting**.
- Optional **Secondary / Cross-Category Buckets (`extraBucketIds`)** let the same transaction appear in multiple filtered category views (e.g., `Beverages → Coffee` + `Entertainment`) without inflating chart totals.

---

## 5. Time Windows & Currencies

- **Currencies:** Native **INR (`₹`, Indian digit grouping `1,24,500`)** and **USD (`$`, `1,245.00`)** support with a user-configurable FX display rate so mixed-currency views unify cleanly while preserving original transaction currency.
- **Rolling Window:** Toggleable presets (**7D**, **14D**, **30D**, **90D**) plus a **custom N-day** rolling window.
- **Custom Monthly Billing Cycle:** User-configurable cycle start day (e.g., `1st` calendar month, or `25th → 24th` salary/statement cycle).
- **Year-to-Date (YTD):** Instant YTD view with optional **Calendar Year (Jan–Dec)** or **Financial Year (Apr–Mar)** toggle.

---

## 6. Local-First Parsing, OCR & Optional OpenAI Fallback

### Bank & Card Statement PDFs / CSVs (Deterministic Local Parsers)
- **Robinhood Gold Credit Card (CSV)** — auto-skips `Declined`, keeps `Payment` as neutral transfers, preserves identical hashes from `Pending` → `Posted`, separates Fuel vs Wholesale, normalizes merchant/description pairs, and extracts latest posted card balance.
- **Bank of America (BofA)** — distinct Checking (`Adv SafeBalance`), Savings (`APY Earned`), and Credit Card (`ACCT ···last4`, Unicode minus payments, credit line & closing day).
- **Chase Bank** (PDF & CSV)
- **State Bank of India (SBI)** & **ICICI Bank**
- **Generic Tabular PDF & CSV Statement Fallbacks**

### Occurrence-Aware Deduplication
- Every imported row receives a deterministic occurrence-indexed hash (`date|direction|amount|currency|merchant[#n]`) so legitimate same-day identical charges (e.g., two `$500` brokerage deposits or two `$2.40` transit rides) both import cleanly, while re-uploading overlapping PDFs or CSVs skips 100% of already-saved entries and marks them `Saved`.

### Payment Screenshot OCR (Client-Side Tesseract.js WASM)
- **Apple Pay**
- **UPI (Generic / BHIM / Bank UPI)**
- **Google Pay (GPay)**
- **PhonePe**
- **Paytm**

### Investment Statement PDFs (Auto-Detected)
- Automatically detects investment/portfolio statements vs. bank statements by structural fingerprints and extracts symbol/scheme, quantity/units, average cost, current value, currency, and asset class with zero manual template selection.

### Heavy Batch Server Fallback & Optional OpenAI
- **Server-Side Ephemeral Fallback:** `POST /api/v1/parse/extract` extracts raw text via `pdftotext` / `tesseract` strictly in memory (never written to disk or logged) for heavy multi-page PDFs or low-power mobile devices, returning raw text to the client to parse and encrypt.
- **Optional OpenAI Adapter:** Users can optionally save their own OpenAI API key (encrypted inside their own vault, never stored in plaintext on the server) and select a model (e.g., `gpt-4o-mini` / `gpt-4.1-mini`) to extract structured transactions/holdings or refine bucket classification from messy receipts or unfamiliar PDFs.

---

## 7. Changelog & Living Backlog

### Implemented (v0.1 Foundation)
- [x] Living specification (`SPEC.md`)
- [x] Go + PostgreSQL backend with embedded migrations, invite-only auth, E2EE vault API, GitHub private data repo auto-bootstrap & sync, and ephemeral OCR/PDF fallback
- [x] Zero-knowledge Web Crypto vault + one-time Recovery Key + IndexedDB offline cache
- [x] Bank PDF parsers (SBI, ICICI, BofA, Chase), Investment PDF auto-parser, Payment screenshot OCR parsers (Apple Pay, UPI, GPay, PhonePe, Paytm), Smart Categorizer (Food, Beverages, Subscriptions, etc.), and optional OpenAI fallback
- [x] Apple/Robinhood-grade Svelte 5 PWA (Overview, Expenses, Subscriptions, Investments, Net Worth, Import Studio, Settings & Admin)
- [x] Docker Compose (memory-tuned Go + Postgres 16) and single-binary deployment docs

### Implemented (v0.2 Multi-Account, Cashflow & CSV Ingestion)
- [x] First-class `Account` model (`schemaVersion: 2`) with automatic statement discovery (balances, credit limits, closing days), **Financial Ecosystem Hub** grouping **Bank of America**, **Chase**, and **Robinhood** with institution-level switching (`inst:<Institution>`) and plain-English net worth flow explanations
- [x] Diverging Earned/Spent + Net cashflow chart, Fixed vs Variable spend segregation, Income (`Salary & Payroll`, `Other Earnings`), Investments (`Invested` cashflow), and `Loans & EMIs` (`Auto / Car EMI`, `Mortgage`, `Student & Personal EMI`)
- [x] Dedicated **Robinhood Gold Card CSV** parser + generic bank/card CSV parser + clipboard CSV paste
- [x] Multi-account **Combined Chase Checking & Savings** single-PDF parser + **Chase Sapphire Preferred** PDF parser + 3-account BofA PDF parsing with full BofA/Chase/Robinhood neutral internal transfer rules and occurrence-aware zero-duplicate re-upload protection
- [x] Automated **Nightly Encrypted GitHub Backup** (`03:00 UTC` daily → `backups/nightly/YYYY-MM-DD/<userId>.enc.json` + live `vaults/<userId>.enc.json`) with bundled zero-knowledge `keyEnvelope` and self-service **Recovery-Key Restore** + `.enc.json` download for every user
- [x] Seamless browser-refresh vault persistence via non-extractable Web Crypto `CryptoKey` in IndexedDB (wiped immediately on Lock / Sign Out)

### Implemented (v0.3 Monarch / Treasury Elevation — PR #18–#20)
- [x] **Monarch-Grade Cashflow & Budget Pacing (PR #18):** Single-bar Income Flow ribbon (`Fixed` + `Variable` + `Invested` + `Saved`), period-over-period delta badges, Top Merchants breakdown (net of refunds), inline monthly budget targets with today's-date pace markers & `BudgetPacingModal`, and Smart Insights action strip
- [x] **Ledger Inspector, Atomic Splits, Auto-Rules & Bill Calendar (PR #19):** Slide-over `TransactionDrawer` for full inline editing, 1-click "Always categorize" merchant rules, atomic multi-leg transaction splitting (deduplication-preserving), `MerchantRulesDrawer` with live match counts & batch apply, CSV ledger export, and monthly Recurring Bill Calendar in Subscriptions
- [x] **Design System Polish, Keyboard Mastery & Account/Loan Tools (PR #20):** Refined Light/Dark surface elevation, crisp `:focus-visible` rings, smooth `160ms` modal/drawer transitions, instant Light ↔ Dark toggle in sidebar & mobile header, global keyboard shortcuts (`⌘K`, `N`, `I`, `1`–`6`, `?`, `Esc`) + `ShortcutsModal`, `AccountEditModal` with account editing, archiving, deletion & transaction-preserving account merging, Wealth Composition Bar, pure `calculateLoanAmortization` Loan/Car EMI payoff tracker, and 0-warning Svelte 5 runes compliance

### Implemented (v0.4 Ecosystem Craft, Triage, Reconciliation & Production Hardening — PR #21–#24)
- [x] **Ecosystem UX Craft Polish (PR #21):** QuickAdd connected directly to first-class Accounts, `Ask Hisaably (⌘K)` institution & account ecosystem quick-chips, brokerage deposit classification, and interactive chart guides
- [x] **Monthly Cashflow Table, Rapid Triage Queue, Duplicate Guard & Pro Ledger (PR #22):** Month-by-month Income/Expense/Invested/Net cashflow table, rapid uncategorized transaction triage queue, automatic duplicate guard detection, and pro ledger multi-facet filters
- [x] **Batch Import Reconciliation & Hardened Chase/BofA CSVs (PR #23):** Multi-file batch import reconciliation summary, paginated review studio for large imports, and hardened Chase & Bank of America CSV statement parsers
- [x] **Go Backend Gzip Compression, Active Device Sessions & VPS Hardening (PR #24):** Zero-dependency stdlib `compress/gzip` HTTP middleware cutting SPA JS & encrypted vault payloads by ~70% over cellular connections, authenticated Active Device & Session Manager (`GET /api/v1/auth/sessions`, `DELETE /api/v1/auth/sessions/{id}`) with friendly device parsing & 1-click remote revoke in Settings, Go `httptest` API/middleware security test suite, and hardened `systemd` (`MemoryMax=512M`) + Caddy automatic-HTTPS reverse proxy templates (`deploy/hisaably.service`, `deploy/Caddyfile.example`)
- [x] **Forensic Auto-Deduplication, Chase Income Healing & Investments Reconciliation (PR #25):** Deterministic multiset auto-deduplicator (`dedup.ts`) running automatically on vault load & multi-file batch import (collapses merchant-drifted & ±1–2d post-date duplicates while strictly preserving split legs, opposite-direction refunds, and intentional `#2` same-statement occurrences), plain Chase Payroll / Interest healing + resilient `*start*` & omitted-first-year Chase PDF parsing, removal of generic bank-prefix auto-rule poisoning (`pmnt sent`) and overbroad `robinhood` investment rules, net brokerage contribution math, and exact Expenses/Overview/Net Worth reconciliation

### Planned / Future Modules
- [ ] Shared household / split expenses vault (per-group shared key)
- [ ] Apple Shortcuts quick-capture integration for iOS screenshots
- [ ] Custom user-defined modules / life-hub widgets (notes, documents, goals)

### Removed / Deferred
- *(None yet — edit this section whenever scope is pruned.)*
