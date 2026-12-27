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
