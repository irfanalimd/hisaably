# AGENTS.md — Repository Guardrails & Engineering Guide for Hisaably

This file defines mandatory rules for all contributors and AI coding agents working on **Hisaably**.

Hisaably is a lightweight, zero-knowledge end-to-end encrypted (E2EE) personal finance hub built with **Go 1.24 + PostgreSQL** (backend) and **Svelte 5 + TypeScript + Tailwind CSS** (frontend), supporting multi-country personal finance workflows (starting with **US** and **India**).

---

## 1. Hard Protection Rule: Do NOT Modify or Regress Existing Bank, Card, or Brokerage Parsers

Multiple developers and agents contribute parsers for different countries (for example, Indian banks, Indian credit cards, and UPI apps alongside existing US banks, US credit cards, and US brokerages).

**STRICT INVARIANT:**
> No matter how much you add or refactor to support custom banks, cards, or brokerages for another region (such as India), **you MUST NOT overwrite, weaken, or alter existing supported US bank, card, and brokerage parsing, deduplication, or accounting behavior.**

### Protected US Implementations (Do Not Alter Unless Explicitly Fixing a Verified US Bug)
The following institutions and layouts are production-tuned and covered by regression tests:
1. **Bank of America (US)**:
   - Checking (`Adv SafeBalance Banking`, `Advantage Plus`), Savings, and Credit Card PDFs (`web/src/lib/parsers/regions/us/bofa.ts`)
   - BofA CSV exports (`web/src/lib/parsers/csvParser.ts`)
2. **Chase (US)**:
   - Combined **Chase Total Checking + Chase Savings** single-PDF multi-account parser (`web/src/lib/parsers/regions/us/chase.ts`)
   - **Chase Sapphire Preferred / Reserve / Freedom** Credit Card PDFs (`web/src/lib/parsers/regions/us/chase.ts`)
   - Chase Checking & Card CSV exports (`web/src/lib/parsers/csvParser.ts`)
3. **Robinhood (US)**:
   - **Robinhood Gold Card** CSV (`Date,Time,Cardholder,Amount,Points,Balance,Status,Type,Merchant,Description` in `web/src/lib/parsers/csvParser.ts`)
   - **Robinhood Brokerage Activity** CSV (`Activity Date,Process Date,Settle Date,Instrument,Description,Trans Code,Quantity,Price,Amount` in `web/src/lib/parsers/brokerageCsvParser.ts`)
   - Strict disambiguation between the two Robinhood CSV formats must never break.
4. **Shared Accounting, Deduplication & Normalization Invariants**:
   - `web/src/lib/parsers/categorizer.ts` (US payroll/income credit-only guards, internal transfer neutrality, card bill payoff neutrality, Robinhood Brokerage vs Card separation)
   - `web/src/lib/vault/dedup.ts` (multiset-safe automatic deduplication preserving `#2` same-day repeats, splits, and purchase+refund pairs)
   - `web/src/lib/vault/normalize.ts` (self-healing rules & poisoned-rule cleanup)

### Prohibited Regressions When Adding Regional Banks/Cards
- **Do NOT edit files inside `web/src/lib/parsers/regions/us/`** when adding Indian or other non-US banks/cards.
- **Do NOT loosen detection regexes** in a way that causes US PDFs/CSVs to match Indian/other detectors (for example, Chase or BofA PDFs mentioning `"Bofa"`, `"Chase"`, `"USD"`, or merchant names must never match `SBI`, `ICICI`, `HDFC`, `Axis`, etc.).
- **Do NOT break date parsing order (`MM/DD` vs `DD/MM`)**: US parsers pass `preferMDY = true`; Indian parsers pass `preferMDY = false`. Keep date-format assumptions scoped strictly to each regional parser.
- **Do NOT break currency detection**: Keep `INR` (`₹`, `INR`, `Rs.`, `IFSC`, `UPI`) detection scoped so USD statements never default to `INR`.
- **Do NOT weaken or delete existing tests** in `web/src/lib/parsers/parsers.test.ts`, `web/src/lib/vault/dedup.test.ts`, `web/src/lib/vault/analytics.test.ts`, `web/src/lib/vault/normalize.test.ts`, or `web/src/lib/vault/portfolioAnalytics.test.ts`.

---

## 2. Regional Parser Architecture (How to Add New Country Banks & Cards Safely)

Parsers are physically separated by region under `web/src/lib/parsers/`:

```text
web/src/lib/parsers/
├── bankParsers.ts            # Thin regional dispatcher & public entry point
├── csvParser.ts              # CSV statement dispatcher (US card/bank + regional/generic CSVs)
├── brokerageCsvParser.ts     # Brokerage activity CSV parser (Robinhood Brokerage + generic)
├── categorizer.ts            # Shared merchant classification & canonical import hashing
├── paymentOcrParsers.ts      # Payment app screenshots (Apple Pay, UPI, GPay, PhonePe, Paytm)
├── investmentParser.ts       # Investment statement PDFs
├── pipeline.ts               # Unified Import pipeline
├── shared/
│   └── statementUtils.ts     # Shared line/date/amount/period/draft helpers (keep additive!)
└── regions/
    ├── us/                   # PROTECTED US PARSERS (BofA, Chase, US detection)
    │   ├── detect.ts
    │   ├── bofa.ts
    │   └── chase.ts
    └── in/                   # INDIA PARSERS (SBI, ICICI, HDFC, Axis, Kotak, etc.)
        ├── detect.ts
        ├── sbi.ts
        └── icici.ts
```

### Checklist for Adding a New Indian (or Other Country) Bank / Card
1. **Create a dedicated regional file** under `web/src/lib/parsers/regions/in/<bank>.ts` (or `web/src/lib/parsers/regions/<iso-country-code>/<bank>.ts` for other countries).
2. **Add narrow, header-anchored detection** in `web/src/lib/parsers/regions/in/detect.ts`:
   - Anchor matches to `headLower` (first 1,000 chars) and/or region-specific signals (`IFSC`, `₹`, `INR`, `Rs.`, bank domain, BIN/statement header).
   - Never use broad unanchored body-text words that could appear as merchant names in US statements.
3. **Wire dispatch cleanly** in `web/src/lib/parsers/bankParsers.ts` (add a new `DetectedDocumentKind` in `types.ts` and a `case` in `parseBankStatementText`).
   - For regional CSV formats, add a dedicated regional parser module under `web/src/lib/parsers/regions/in/` and call it from `csvParser.ts` **after** the existing Robinhood Brokerage and Robinhood Gold Card header checks.
4. **Keep merchant categorization additive**:
   - If adding Indian merchants/banks to `categorizer.ts`, append region-specific patterns without altering existing US patterns or weakening `direction === 'credit'` guards on income rules.
   - Never add generic bank-rail words (e.g., `upi`, `neft`, `imps`, `pmnt sent`, `zelle`, `transfer`) as broad category rules that hijack unrelated transactions.
5. **Add isolated unit tests** using **synthetic/anonymized fixtures only** (e.g., `web/src/lib/parsers/regions/in/indiaParsers.test.ts`).

---

## 3. Mandatory Verification Gates Before Every Commit / PR

Every change must pass all four checks with zero regressions:

```bash
# 1. Frontend typecheck & Svelte diagnostics (MUST be 0 errors and 0 warnings)
cd web && npm run check

# 2. Full frontend unit test suite (ALL US, India, E2EE, dedup, analytics & portfolio tests)
cd web && npm test

# 3. Frontend production bundle
cd web && npm run build

# 4. Go backend tests
go test -count=1 ./...
```

---

## 4. Zero-Knowledge Privacy, Security & UI Standards

- **Public Repo Privacy**: `irfanalimd/hisaably` is **public**. NEVER commit real bank statements, PDFs, CSV exports, personal transaction history, portfolio holdings, `.env`, or API/GitHub tokens. All tests must use synthetic fixture data.
- **Zero-Knowledge E2EE**: All vault data (transactions, accounts, holdings, balances, rules) is encrypted client-side with AES-256-GCM before leaving the browser. Never send plaintext financial records to the Go backend.
- **UI & Design Restraint**:
  - Use existing design tokens (`--bg`, `--bg-elevated`, `--bg-subtle`, `--text`, `--text-muted`, `--accent`, `--danger`, `--border`, `.surface`, `.surface-subtle`, `.tabular`).
  - Interactive SVG charts must bind `viewBox` width to `bind:clientWidth`, map pointer coordinates via `svgEl.getScreenCTM().inverse()` for exact 1:1 hover alignment, and use `cursor-default` (never `cursor-crosshair`).
  - Do not display noisy amber warning banners for routine automatic handling (e.g., skipped declined charges or auto-deduplicated rows); reserve warnings for genuine user-actionable failures.
