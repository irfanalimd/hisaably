# Hisaably — Living Design Specification

Status: **Active** · Mode: **Operate** (precision, scanability, calm financial instrument)  
Last updated: 2026-12-27

> This is a living document. Append settled design decisions, experiment outcomes, and visual-audit findings; remove superseded rules as the UI evolves.

---

## 1. Reference Design Skills (Open Source)

Grounded in vouched open-source agent design frameworks installed locally in `/home/ubuntu/.gemini/antigravity/skills/`:

- **`pbakaus/impeccable`** (★131k) — *Operate mode discipline, Craft Floor, anti-slop rules, layout rhythm, WCAG AA contrast, color roles.*
- **`emilkowalski/skills`** (★68k — `emil-design-eng` & `apple-design`) — *Motion gating (no animation on 100+/day keyboard actions like `⌘K`), compositor-only transitions, instant `:active` press feedback, exponential ease-out curves, optical tracking/leading, pointer-gated hovers, reduced-motion respect.*
- **`vercel-labs/agent-skills`** (★36k — `web-design-guidelines`) — *Semantic HTML, `:focus-visible`, accessible controls, keyboard order.*
- **`anthropics/skills`** (★212k — `frontend-design`) — *Strong intentional point of view over generic Tailwind defaults.*

---

## 2. Visual World & Direction Experiment

### Evaluated Directions
Before changing application code, three Light + Dark directions were rendered side-by-side in `scratch/design-experiments.html` / `design-experiments.png`:

| Direction | Palette (Light / Dark) | Type | Verdict |
| --- | --- | --- | --- |
| **A · Warm Editorial Paper** | `#F5F3EE` / `#131312` · Forest Emerald & Terracotta | `Instrument Sans` | **Selected** — seamlessly unifies the signed-in dashboard with the approved `AuthGate.svelte` sign-in page; eliminates stark `#FFFFFF` + neon Robinhood green/orange fatigue; calm, enduring editorial authority. |
| **B · Swiss Crisp Slate** | `#F7F8FA` / `#0D0F12` · Teal & Cobalt | `Plus Jakarta Sans` | Clean Mercury/Linear feel, but creates a jarring visual seam from the warm paper `AuthGate` login screen. |
| **C · Botanical Wealth Journal** | `#F8F7F3` / `#111311` · Jade & Antique Brass | `Instrument Sans` | Pleasant warmth, slightly heavier olive/brass tint that feels less neutral alongside multi-institution account colors. |

### Signature Product Decisions
- **Warm Paper & Obsidian Continuity:** Same tactile world from sign-in through every dashboard, drawer, chart, and dark-mode surface.
- **Calm, Authoritative Color Restraint:** Replace neon `#00C805` / `#FF5000` with composed editorial forest emerald (`#147D55` light / `#34C78A` dark), terracotta vermilion (`#C2412D` / `#E86F5A`), slate blue (`#2B5EA7` / `#6EA0E8`), ochre amber (`#B57A18` / `#DDA33C`), and muted indigo (`#5A55A6` / `#8B85D6`).
- **No Unnecessary Chrome:** Flatten nested cards, avoid decorative kickers/eyebrows where headings suffice, use generous whitespace rhythm and hairline dividers instead of stacked borders.

---

## 3. Semantic Color Tokens (`web/src/app.css`)

Light and Dark themes are composed explicitly — never mechanically inverted.

| Token | Light | Dark | Role |
| --- | --- | --- | --- |
| `--bg` | `#F5F3EE` | `#131312` | Primary page canvas |
| `--bg-rail` | `#EFECE5` | `#171614` | Recessed desktop navigation sidebar |
| `--bg-elevated` | `#FCFBF8` | `#1B1A18` | Elevated sheets, cards, popovers, drawers |
| `--bg-subtle` | `#ECE8DF` | `#23211E` | Recessed pill bars, hover washes, muted chips |
| `--bg-active` | `#E5E0D5` | `#2B2925` | Active sidebar navigation row |
| `--border` | `#E2DDD3` | `#2B2925` | Default 1px hairline separator |
| `--border-strong` | `#CEC8BC` | `#3B3833` | Emphasized hairline / chart zero axis |
| `--text` | `#1C1B19` | `#ECEBE7` | Primary foreground ink |
| `--text-muted` | `#67635B` | `#98938A` | Secondary labels & metadata (≥4.5:1 AA) |
| `--text-faint` | `#8F8A80` | `#6D6961` | Axis ticks, subtle hints, disabled marks |
| `--accent` | `#147D55` | `#34C78A` | Positive / earnings / savings / focus |
| `--accent-soft` | `rgba(20, 125, 85, 0.10)` | `rgba(52, 199, 138, 0.13)` | Positive tinted pill / callout ground |
| `--danger` | `#C2412D` | `#E86F5A` | Spending / outflow / liabilities / errors |
| `--danger-soft` | `rgba(194, 65, 45, 0.10)` | `rgba(232, 111, 90, 0.14)` | Negative tinted pill / callout ground |
| `--info` | `#2B5EA7` | `#6EA0E8` | Investments / portfolio / primary data line |
| `--info-soft` | `rgba(43, 94, 167, 0.10)` | `rgba(110, 160, 232, 0.14)` | Investments tinted pill / callout ground |
| `--warning` | `#B57A18` | `#DDA33C` | Loans / auto EMIs / cautious alerts |
| `--fixed` | `#5A55A6` | `#8B85D6` | Fixed & recurring commitments |

### Data Visualization Palette (`web/src/components/investments/palette.ts`)
- Series order: `['#2B5EA7', '#C85A32', '#167954', '#B8821E', '#9B4D75', '#1B7D7A', '#5C549E']`
- Neutral other: `#8F8A80` · Uninvested cash: `#C9C3B6`
- Heatmap tints: warm forest emerald (`rgba(20, 125, 85, α)`) and muted terracotta (`rgba(194, 65, 45, α)`), outline-ring hover instead of jerky scale transform.

---

## 4. Typography

- **Primary UI & Display:** `"Instrument Sans"` (400 / 500 / 600 / 700), system fallback stack.
- **Monospace (strictly codes, tickers, hashes, shortcuts):** `"JetBrains Mono"` (400 / 500).
- **Numeric Precision:** `.tabular` (`font-variant-numeric: tabular-nums`) on every monetary value, percentage, share count, and table figure.
- **Optical Tracking:** Hero figures use `-0.035em` letter-spacing with `line-height: 1.0`; section titles use `-0.015em` to `-0.02em`.

---

## 5. Motion & Interaction Craft

- **Curves:**
  - `--ease-out: cubic-bezier(0.23, 1, 0.32, 1)` (entrances, popovers, button presses)
  - `--ease-in-out: cubic-bezier(0.77, 0, 0.175, 1)` (on-screen state shifts)
  - `--ease-drawer: cubic-bezier(0.32, 0.72, 0, 1)` (iOS-style slide-overs)
- **Gating:**
  - `⌘K` Ask Drawer: **no open/close animation** (100+/day keyboard shortcut).
  - Dropdowns/popovers: trigger-anchored `transform-origin`, `160ms var(--ease-out)`, `scale(0.96)` → `scale(1)` + `opacity`.
  - Buttons: instant `:active { transform: scale(0.97); }`, `120ms var(--ease-out)`.
  - Never use `transition: all`. Gate `:hover` transforms with `@media (hover: hover) and (pointer: fine)`.
  - Full `@media (prefers-reduced-motion: reduce)` support.

---

## 6. Charting & Accessibility Rules

- Every interactive SVG chart binds `viewBox` width to `bind:clientWidth`, maps pointer coordinates through `svgEl.getScreenCTM().inverse()` for exact 1:1 hover alignment, and uses `cursor-default` (never `cursor-crosshair`).
- Themed `::selection`, `caret-color`, scrollbars, and `:focus-visible` outlines.
- On tinted banners/surfaces (e.g., S&P 500 comparison callout), secondary ink is derived from the foreground/hue — never generic washed-out gray.

---

## 7. Experiment & Visual Audit Log

- **Direction Experiment (`scratch/design-experiments.png`):** Compared Warm Editorial Paper (A), Swiss Crisp Slate (B), and Botanical Wealth Journal (C) in Light & Dark. Selected **A** for seamless continuity with the approved `AuthGate.svelte` sign-in world.
- **Visual Audit Pass 1 (`scratch/after/` — 11 Light & Dark Retina captures):**
  - *Fixed P0:* `AllocationDonut.svelte` side-by-side grid squished ticker labels inside the half-width card. Refactored to a centered `180px` donut stacked cleanly above a full-width ranked breakdown with ticker, muted subtitle, bar gauge, dollar value, and percentage — zero truncation.
  - *Fixed P1:* Removed duplicate `"Monthly"` granularity text beside the `[Chart | Monthly]` toggle in `OverviewModule.svelte`.
  - *Fixed P1:* Upgraded Ecosystem card grid to `sm:grid-cols-2 lg:grid-cols-4` when 4 institutions exist so `Chase` never sits orphaned on row 2.
  - *Fixed P2:* Removed the standalone `Local-First` kicker above `Import` in `IngestModule.svelte` and integrated local-parsing confirmation cleanly into the subtitle line.
- **Verified Craft Check:** Warm paper (`#F5F3EE`) & obsidian (`#131312`) depth reads consistently across all 7 tabs, zero neon remnants, crisp dashed gridlines & tabular axis ticks on every SVG chart, instant `⌘K` Ask Drawer, 1:1 pointer hit-testing preserved.

---

## 8. Mobile-First & iOS Safari Craft (Cycle 1)

Target viewports: **`390×844` (iOS Safari & Mobile Chrome)** and **`1440×920` (Desktop)**.

### Mobile Navigation Architecture
- **Calm Top Header (`md:hidden`, sticky, `.chrome-bar`, `.safe-top`):** Left `Hisaably` wordmark (`17px`, `-0.025em`) + 6px sync status dot; right holds exactly **2** generous `44×44px` controls (`Search` → `AskDrawer` and `NotificationBell`).
- **Bottom Tab Bar (`md:hidden`, fixed, `.chrome-bar`, `.safe-bottom`, `min-h-[52px]`):** 5-slot thumb zone — `Home` · `Spend` · centered elevated **`+`** Quick Entry (`44×44px` circular `--text` fill) · `Invest` · `More`.
- **`MobileMoreSheet.svelte`:** iOS bottom sheet (`rounded-t-[20px]`, `.sheet-grab`, `safe-bottom`) housing a 2×2 destination grid (`Import`, `Subscriptions`, `Net Worth`, `Settings`) plus hairline utility rows (Display Currency `$ USD` / `₹ INR`, Appearance Light/Dark, Sync Status, Lock Vault).
- **Desktop Sidebar Alignment:** Centered `Hisaably` wordmark (`20px`, `-0.03em`) at the top of the `236px` left rail; currency toggle pill moved cleanly into the bottom utility bar alongside Theme, Shortcuts, and Lock controls.

### Responsive Bottom-Sheet System (`<640px`)
- All 11 overlays, drawers, and popovers adapt into bottom sheets on `<640px` (`rounded-t-[20px]`, `.sheet-grab`, `max-h-[88dvh]`, `overscroll-contain`, `safe-bottom`, `260ms var(--ease-drawer)` slide-up compositor animation) while preserving desktop modals, right slide-overs, and trigger-anchored popovers on `sm:`+.
- `AskDrawer` preserves **0ms instant open with no animation** on `sm:`+ (`⌘K` frequency rule) via `.animate-sheet-instant`.
- `NotificationBell` portals its mobile bottom sheet to `document.body` so the sticky header's `backdrop-filter` never creates a `position: fixed` containing-block trap.

### Dynamic Code-Splitting & Fast Mobile Boot
- `AuthGate` stays static for fastest cold-start login; `Shell` and `QuickAddModal` load asynchronously after unlock (`QuickAddModal` idle-prefetched so `+` taps stay instant).
- All 7 modules load via `MODULE_LOADERS` dynamic `import()` with an in-memory component cache (0ms repeat switches, zero flicker), immediate `overview` prefetch, `requestIdleCallback` soft prefetching for remaining tabs, `onpointerenter`/`ontouchstart` intent prefetching, URL hash sync (`#overview` … `#settings`) for iOS refresh and swipe-back preservation, and a calm editorial skeleton placeholder on rare uncached loads.
- Google Fonts load non-render-blocking (`media="print" onload="this.media='all'"` with `<noscript>` fallback).
- `pdfjs` and `tesseract` remain isolated async vendor chunks.

### MIME, Cache & ETag Hardening (`internal/web/embed.go`)
- Registers and explicitly enforces `text/javascript; charset=utf-8` on `.mjs` (`pdf.worker.min-*.mjs`) and `application/manifest+json; charset=utf-8` on `.webmanifest`.
- Startup SHA-256 `ETag` with RFC 9110 `If-None-Match` → `304 Not Modified` handling for `index.html`, `manifest.webmanifest`, and `icon.svg` (`Cache-Control: no-cache`), while `/assets/*` stays `public, max-age=31536000, immutable`.

### iOS Safari & Accessibility Foundations
- Removed `maximum-scale=1` from viewport meta tag; switched `apple-mobile-web-app-status-bar-style` to `default`; updated `manifest.webmanifest` to `#f5f3ee` and `icon.svg` to Warm Editorial `#1C1B19` / `#FCFBF8` / `#34C78A`.
- Unlayered `@media (max-width: 639px)` rule forces `font-size: 16px` on form controls (`<16px`) to eliminate iOS Safari focus auto-zoom without shrinking intentionally large inputs (`.text-lg`/`.text-xl`/`.text-2xl`).
- `store.svelte.ts` `applyTheme()` toggles both `.dark` and `.light` classes and dynamically syncs `<meta name="theme-color">` (`#131312` dark / `#f5f3ee` light).
- Added `touch-action: manipulation`, `-webkit-tap-highlight-color: transparent`, `.safe-top`, `@media (prefers-reduced-transparency: reduce)` solid surface fallback for `.chrome-bar`, and `prefers-reduced-motion: reduce` coverage for all sheet animations. Removed the last `transition-all` (`TriageDrawer.svelte`).

### Mobile Layout Polish & Cycle 2 Backlog
- **Completed in Cycle 1 (`390×844`):** `OverviewModule` hero stack + compact metric strip + sticky `Month` column with swipe cue + wrapping Recent Activity header; `ExpensesModule` 2-line mobile ledger rows (category pill on line 2, trailing delete hidden on `<640px`, safe-area bulk bar offset); `IngestModule` responsive stacked cards for transactions, brokerage activity, and holdings; `SubscriptionsModule` 2-row mobile commitments; `InvestmentsModule` tighter `2×3` KPI tiles + 2-line activity log + `px-3.5` tables; `NetWorthModule` clean non-colliding account rows; `SettingsModule` `min-w-0 truncate` on invites, backups, and users rows.
- **Cycle 2 Backlog:** Gesture-driven interactive drag-to-dismiss sheets (Pointer Events + velocity projection per Apple Fluid Interfaces); swipe-to-edit/categorize row actions in Expenses; dedicated compact mobile card layout for `HoldingsTable.svelte`; self-hosted font subsetting evaluation (`woff2`); PWA offline read-only banner + install prompt; real-device iOS Safari keyboard & Dynamic Island feel-check.

---

## 9. Daily Mobile Comfort & Touch Ergonomics (Cycle 2)

Focused on calm, high-frequency mobile workflows on **`390×844` (iOS Safari & Mobile Chrome)** with zero gimmick bloat.

### 1-Tap Smart Quick-Add & Numeric Keypad Discipline
- **`inputmode="decimal"` sweep:** Applied to monetary, quantity, rate, and price numeric inputs across `QuickAddModal`, `AccountEditModal`, `TransactionDrawer`, `BudgetPacingModal`, `CategoryManagerDrawer`, `SubscriptionsModule`, `InvestmentsModule`, `NetWorthModule`, `IngestModule`, `HoldingsTable`, and `SettingsModule` so iOS Safari opens the decimal keypad instead of full QWERTY.
- **`QuickAddModal.svelte`:**
  - Replaced the `Type` `<select>` with a 2-option segmented pill toggle (`Expense` | `Income`) for instant 1-tap switching.
  - Made `Note` collapsible behind a quiet `+ Add note` button so the sheet breathes above the iOS software keyboard.
  - **Smart account auto-select:** Respects an explicit single-account switcher selection, then `localStorage['hisaably:lastQuickAddSource']` (if still active/valid), then the most-used active card/account in `vault.transactions`, falling back to `'Manual'`. Persists the chosen source on submit.
  - **Recent merchants quick-chips:** Horizontal scroll strip (up to 6 distinct newest non-transfer merchants, with right-edge fade hint) above Merchant; tapping fills Merchant, last `bucketId`, last `direction`, and matching `source`/`accountId` (when still valid).
  - **Save confirmation toast:** Non-blocking transition-driven pill toast in `Shell.svelte` positioned above the mobile tab bar (`bottom-[calc(4.75rem+env(safe-area-inset-bottom))] md:bottom-6`) with soft `navigator.vibrate?.(10)` no-op haptic and `prefers-reduced-motion` opacity-only fallback.

### Touch-Safe Interactive Charts & Heatmap
- Replaced `touch-none` with `touch-pan-y` across all **7** interactive SVG charts (`CashflowChart`, `InteractiveChart`, `AllocationDonut`, `HoldingPlChart`, `MonthlyFlowsChart`, `PortfolioLineChart`, `StackedHoldingsChart`) so vertical finger flicks scroll the page natively while taps and horizontal scrubs inspect data via `getScreenCTM().inverse()` with graceful `onpointercancel` cleanup.
- **`MonthlyReturnsHeatmap.svelte`:** Switched month and year cells to `<button type="button">` with pointer-type-aware hover (`mouse` only) and tap-to-pin comparison (`onclick` toggle against benchmark) so iOS users can compare Portfolio vs S&P 500 with a single tap without hover/click double-toggle conflicts. Added `sticky left-0 bg-[var(--bg-elevated)]` `Year` column and `<640px` right-edge fade hint.

### Clean Mobile Expense Triage (`ExpensesModule.svelte`)
- On `<640px`, row selection checkboxes stay hidden behind a compact `"Select"` ↔ `"Done"` toggle in the ledger header, freeing horizontal space for merchant + amount and preventing accidental checkbox taps while opening `TransactionDrawer`. Checkboxes remain always visible on `sm:`+.
- Top secondary actions (`Rules`, `Categories`, `Export`, `Add`) maintain `min-h-[40px]` touch targets with tight calm spacing on `<640px`; line-2 mobile category pills enlarged to `min-h-[28px] px-2.5 py-1`.

### Frictionless Mobile Import (`IngestModule.svelte`)
- Parser, `ingestFile`, and `processFiles` paths remain completely untouched.
- On `<640px`, replaced the drag-and-drop box with two side-by-side editorial trigger cards (`min-h-[104px]`): **Screenshot / Photos** (`accept="image/*"`, opens Photos directly) and **PDF / CSV Statement** (`accept=".pdf,.csv,application/pdf,text/csv"`, opens Files/iCloud Drive directly), plus a quiet `"Paste from clipboard"` button when Clipboard API exists (no `"Cmd/Ctrl + V"` copy on mobile). Desktop drag-and-drop dropzone stays intact on `sm:`+.

### Investments, Net Worth & Subscriptions Mobile Ergonomics
- **`HoldingsTable.svelte`:** Added dedicated mobile card list (`md:hidden`) with mobile sort selector + direction toggle, Row 1 (dot, ticker, type pill, market value), Row 2 (name, total return), Row 3 (shares · avg · tappable mark price, weight %, `40×40px` pencil edit trigger with `inputmode="decimal"` inline edit). Desktop `<table>` remains unchanged on `md:`+.
- **`NetWorthModule.svelte`:** On `<640px`, replaced inline balance `<input>` on account rows with a single-line tappable balance + chevron button (`min-h-[40px]`) opening `AccountEditModal`, preserving full account names and keeping desktop inline editing on `sm:`+.
- **`SubscriptionsModule.svelte`:** Added `<640px` right-edge fade hint on the horizontal `Upcoming in 30 Days` scroll strip matching the editorial scroll cue pattern.

---

## 10. Native Sheet Gestures, Keychain Auth & Cold-Boot Trim (Cycle 3)

Focused on native iOS feel, password-manager compatibility, and leaner initial mobile parse on **`390×844` (iOS Safari & Mobile Chrome)**.

### Swipe-Down-to-Dismiss Bottom Sheets (`web/src/lib/ui/sheetSwipe.ts`)
- Zero-dependency Svelte 5 attachment `swipeToDismiss(onClose)` mounted via `{@attach ...}` on the **sheet panel element** (never the backdrop) across all **12** existing mobile sheets (`MobileMoreSheet`, `QuickAddModal`, `AskDrawer`, `CategoryPickerModal`, `TransactionDrawer`, `AccountEditModal`, `BudgetPacingModal`, `CategoryManagerDrawer`, `MerchantRulesDrawer`, `TriageDrawer`, `AccountSwitcher`, `NotificationBell`) plus the new mobile `SubscriptionsModule` edit bottom sheet.
- Active only on `(max-width: 639px)`; ignores `input`/`textarea`/`select`/`[contenteditable]`/`[data-no-sheet-swipe]` touches; starts from `.sheet-grab` / top 44px handle OR when the closest scrollable ancestor has `scrollTop <= 0`.
- Commits vertically only after `dy > 6` and `dy > |dx| * 1.15` (preserving horizontal chip rails and inner upward scrolling); clears inline `animation`/`transition` and drives compositor-only `translate3d(0, dy, 0)` (keeping `animation: none` after drag so snap-back never replays the mount keyframe).
- Dismisses when `dy > 96` or downward velocity `> 0.55 px/ms` (with `dy > 32`); otherwise snaps back with `transform 220ms cubic-bezier(0.32, 0.72, 0, 1)`, skipping snap-back under `prefers-reduced-motion: reduce`.

### Face ID / iCloud Keychain Auth Polish (`AuthGate.svelte`)
- Added `action="/api/v1/auth/login" method="post"` (preserving `onsubmit` + `preventDefault()`) so iOS Safari, iCloud Keychain, and 1Password reliably offer Face ID autofill and save prompts.
- Added semantic `name`, `autocomplete`, `autocorrect="off"`, and `enterkeyhint` attributes across `#auth-email`, `#auth-pass`, `#reg-name`, `#reg-invite`, `#rec-key`, and `#rec-new-pass`, enlarged `#auth-pass` right padding `pr-8` → `pr-10` to clear the `44×44px` eye toggle, and added explicit safe-area top/bottom padding with flexible header wrapping.

### 1-Tap Mobile `Ask Vault` (`AskDrawer.svelte` & `queryEngine.ts`)
- Auto-focuses the search input on desktop (`min-width: 640px`) only so mobile opens directly to tappable insight chips without the keyboard covering half the sheet.
- Added inline clear (`×`) button when `query.trim().length > 0`, `min-h-[34px] px-3 text-xs` chips with active-state contrast highlight, and a right-edge fade hint on the horizontal rail.
- Added combined `Food & Coffee` branch in `queryEngine.ts` (non-double-counting) so `'Food & Coffee YTD'` matches both Food and Coffee alongside `'This month spend'`, `'Where did my money go?'`, institution chips, `'Subscriptions'`, and `'Net worth snapshot'`.

### Mobile `Subscriptions` Edit Sheet & Calendar Detail (`SubscriptionsModule.svelte`)
- Replaced cramped `<640px` inline row actions with clean 1-tap rows (merchant, category/cadence/next bill date, bold amount, trailing `ChevronRight`) opening an iOS bottom sheet editor with `.sheet-grab`, `swipeToDismiss`, `safe-bottom`, `inputmode="decimal"`, Pause/Resume, Delete, and Save — keeping desktop inline controls intact on `sm:`+.
- Enhanced the **Bill Calendar** day-detail strip with the selected day's converted total and full-row tap-to-edit (opening the bottom sheet in-place on `<640px` without losing calendar scroll position).

### Mobile `Settings` Tap-Target Polish (`SettingsModule.svelte`)
- Upgraded preference toggles, save/action buttons, session refresh/revoke, backup restore, reset controls, repo sync actions, and invite controls to `min-h-[40px]` (`42px` on primary submits) on `<640px`, with `p-4 sm:p-5` card padding, `inputmode="numeric"` on integer fields, and `break-words`/`break-all` wrapping for long emails, repo names, and session timestamps.

### Cold Mobile Boot Trim (`store.svelte.ts`, `InvestmentsModule.svelte`, `IngestModule.svelte`)
- Replaced static `deriveHoldingsFromActivities` import in `store.svelte.ts` with `registerHoldingsDeriver(fn)` hook + lazy async `import('./portfolioAnalytics')` fallback (zero edits to `portfolioAnalytics.ts` or `brokerageCsvParser.ts`). Both `InvestmentsModule.svelte` and `IngestModule.svelte` register the deriver at module init.
- Entry chunk `index-*.js` trimmed from **`215.92 kB` (`70.30 kB` gzip)** → **`196.23 kB` (`62.67 kB` gzip)** (**−19.69 kB / −7.63 kB gzip**).
