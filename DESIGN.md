# vet402: three visual worlds

Do not mix them. A methodology page that looks like a dashboard card grid, or Operate chrome on the home page, is a product error.

## Front page (monochrome, question and receipt, 2026-12-09)

Neutral greys only (R = G = B), on white; dark follows `prefers-color-scheme`. The page owns one question, **"You paid. Did it arrive?"**, and answers it with a real receipt: the latest delivered purchase vet402 made with its own money, read from the public export, not a sample. No paste-field-first hero, no card grid.

Applies to: `/` only. `SiteChrome` hides the shared header and footer on `/` only. Implementation: `src/app/page.tsx`, `src/app/home.module.css` (sections from `2026-12-09` on; the receipt and its stack live there). Direction contract: `.impeccable/surfaces/src-app-page-tsx.md`.

This replaces the 2026-11-21 first screen that was paste-and-check only (URL field as the hero). The paste check now sits directly below the hero as "Check a seller".

### First screen (`.qHero`)

Two columns, 7fr / 5fr, gap `clamp(40px, 6vw, 88px)`; one column under `960px` (receipt capped at `560px`).

- Left: `h1` in two lines ("You paid." / "Did it arrive?"), Inter 800, `clamp(3.25rem, 8.2vw, 6rem)`, line-height `0.96`, tracking `-0.04em`. One lede (`clamp(1.0625rem, 1.5vw, 1.25rem)`, max `32em`). Two square buttons (radius `0`, min-height `52px`): **Add to your agent** filled black, **Check a seller** outlined in ink. Then four ledger counts under a 1px ink rule: Fragment Mono numbers (`clamp(1.375rem, 2.2vw, 1.75rem)`, tabular) over Inter labels; 2 x 2 under `760px`.
- Right: the receipt stack.
- Ground: a 22px dot grid (`rgba(0,0,0,.09)`, dark `rgba(255,255,255,.08)`) behind the first screen only, fading out at the bottom. The paste field lives in the next section (`#lp-check`), not in the hero.

### The receipt (signature component)

- **Sheet:** 1px ink border, page background, padding `26px 28px 22px`. Head: "vet402 receipt" and the purchase time in UTC (Fragment Mono) over a **2px ink rule**. The small uppercase, tracked head is the receipt's own printed header; it is not a label style for headings elsewhere.
- **Rows:** Seller, Paid (amount, asset, chain), Transaction (explorer link when public). Labels Inter in `--lp-ink-3`; values Fragment Mono. Foot: source line (public export link) above a dashed rule.
- **Stamps L0 / L1 / L2:** one row each with a 28px SVG mark, `L0`–`L2` in bold plus a plain label, and the value in Fragment Mono on the right. Shapes carry the verdict, never hue:
  - filled square = pass
  - dashed square (`stroke-dasharray 4 3`) = unverified / not checked
  - square with a cross = fail
  The L0–L2 story is told by these stamps; no separate L0–L2 section on `/`.
- **Paper stack and tilt:** two blank sheets behind the receipt, offset and rotated (`translate(14px,14px) rotate(1.6deg)` and `translate(26px,26px) rotate(3.2deg)` at 0.7 opacity). The receipt rests at `rotateX(2deg) rotateY(-4deg)` under `perspective: 1400px` with a three-layer soft shadow; on hover it straightens and lifts `6px`. Soft, neutral shadows only; no hard offset shadow.
- **Dark paper:** page `#090909`, receipt face `#161616` with a `rgba(255,255,255,.55)` border and a 1px inner top highlight, back sheets `#111111`.

### Motion (once, on load)

Print, then stamp. Type uses seven sizes only: 13, 15, 17, 20, 28, 36 and 96px (section headings 36px/700). Stamps sit a few degrees off square. Back sheets fan out (`900ms`); the receipt prints top to bottom (clip-path reveal with a settling tilt, `1100ms`); then the stamps press in order L0, L1, L2 at `900 / 1040 / 1180ms` (scale `1.7` to `1`, blur `3px` to `0`, `520ms`). Ease `cubic-bezier(0.16, 1, 0.3, 1)` throughout. It plays once and never loops. Primary hero button lifts `2px` on hover.

**`prefers-reduced-motion: reduce`:** stamps, sheets and receipt print do not animate (shown set); receipt, button and moment transitions are off.

### Type

Inter (`next/font/google`, `--font-inter`) carries every word: question, lede, buttons, labels, stamp names. Fragment Mono (`--font-fragment`, self-hosted) only for hosts, transaction strings, amounts, times and numbers (receipt values, stamp values, ledger counts). Martian appears on the wordmark in the local top bar only.

### Tokens (`home.module.css`, on `.lp`)

| Token | Light | Dark |
| --- | --- | --- |
| `--lp-bg` | `#ffffff` | `#090909` |
| `--lp-surface` | `#f7f7f7` | `rgba(255,255,255,.03)` |
| `--lp-ink` | `#000000` | `#f7f7f7` |
| `--lp-ink-2` | `#333333` | `#d1d1d1` |
| `--lp-ink-3` | `#5c5c5c` | `#a3a3a3` |
| `--lp-ink-4` | `#6e6e6e` | `#8f8f8f` |
| `--lp-rule` | `#dedede` | `rgba(255,255,255,.1)` |
| `--lp-rule-soft` | `#ededed` | `rgba(255,255,255,.06)` |
| `--lp-btn-bg` / `--lp-btn-ink` | `#000000` / `#ffffff` | `#f7f7f7` / `#090909` |
| `--lp-focus` | `#000000` | `#f7f7f7` |
| receipt face / back sheet (dark only, literal) | — | `#161616` / `#111111` |

### Front page rules

- Colours stay R = G = B greyscale with no accent hue, in light and dark.
- Verdict meaning comes from the stamp shape; grey ink may repeat, the mark must differ.
- Mono only on hosts, transactions, amounts, times and numbers.
- The receipt shows a real purchase from the public data, never a mock row. The four counts render only when the ledger has a read time (`readAt`), which is printed in the open-data block below.
- Motion happens once on load, in the order print then stamp; reduced motion shows the finished state.
- Capability rows label shipped work **Live** and planned work **Coming**.

## Public default (monochrome, 2026-11-29 D1)

The rest of the public site uses the same neutral scale as the home page, wired through `src/app/globals.css` `@theme` and `src/app/layout.tsx` (Inter on `--font-sans` and `--font-display`). Martian is reserved for the shared wordmark (`Wordmark.tsx` only). Fragment Mono (`--font-mono`) is for code, `pre`, table numerics, URLs, transaction hashes, and amounts — not body copy, headings, buttons, or nav.

Ground: white paper sheets on a `#f7f7f7` field with a light dot grid on `html` (same idea as the purchase card on `/`). Spacing follows existing `sheet` / `sheet-pad` rhythm (`3rem`, `1rem` under `640px`).

### Tokens (`globals.css` `@theme`, site default)

| Token | Value | Use |
| --- | --- | --- |
| `--color-brand-deep` | `#000000` | Primary ink, focus ring |
| `--color-brand` | `#333333` | Body emphasis, links |
| `--color-brand-lift` | `#5c5c5c` | Secondary text |
| `--color-brand-mist` | `#6e6e6e` | Captions, rules (not body below `#767676`) |
| `--color-focus` | `#000000` | Focus ring (non-text) |
| `--color-signal` | `#333333` | Caret, status text |
| `--color-warn-ink` | `#333333` | WARN label ink (meaning from shape) |
| `--color-block-ink` | `#000000` | BLOCK label ink (meaning from shape) |
| `--color-paper` | `#ffffff` | Sheet surface |
| `--color-ground` | `#f7f7f7` | Page field, header/footer |
| `--color-hair` | `#dedede` | 1px rules |
| `--font-sans` / `--font-display` | Inter | Prose, headings, UI |
| `--font-mono` | Fragment Mono | Data and code only |

### Verdicts and ALLOW/WARN/BLOCK

Colour does not carry verdict meaning on the public default surface. Use shape and wording: filled square = pass/ALLOW, dashed square = WARN/unverified, square with cross = fail/BLOCK (`VerdictShapeMark.tsx`, `Figures.tsx` / `VerdictMark`). Grey ink may repeat; the mark must differ.

Applies to: all public routes except `/`, the methodology document list below, and `/dashboard/*`.

## Methodology documents (IETF RFC paper)

Navy / paper. Martian display + Fragment Mono body. Running head, sheet, `doc-head`, `doc-title`, `rule-double`, numbered sections. Implemented by wrapping the page `<main>` in `.rfc-doc`, which overrides the global tokens inside that subtree only (`globals.css`).

Applies only to:

- `/observatory/methodology`
- `/integrity`
- `/accuracy`
- `/corrections`
- `/legal/*` (terms, privacy, notice)

No other route may use `.rfc-doc` (`tests/design-worlds.test.ts`).

Inside `.rfc-doc`, legacy navy tokens apply (`#233456` / `#3e537c` / `#55688c` / `#8f9cb2`, paper `#ffffff`, ground `#eef0f3`, hair `#dfe3e9`, functional warn/block hues, cyan focus/signal as before).

## Signup (`/signup`)

Public account creation on the monochrome public surface (not Operate). Forms use shared `doc-input` / `doc-title` classes typed in Inter; no dashboard zinc cards.

## Operate (dashboard)

Zinc SaaS. Stripe / Linear / Vercel density. Sidebar, cards, forms, live regions on errors.

Applies to: `/dashboard/*` including login. Unchanged on purpose.

## Figures (public default, 2026-09-02)

Measured numbers may be drawn as figures. `Figure N.` caption, paper ground, 1px rules. Fills read from `--color-*` tokens so `.rfc-doc` pages keep navy figures while the default site stays grey. Verdict marks pair **shape** with ink; three outcomes must be distinguishable without hue. Components: `src/components/site/Figures.tsx`, arithmetic in `src/lib/figures/share.ts`. No decorative charts.

## Visual direction

Lettering and tokens live in `src/app/globals.css`, `src/app/fonts.ts`, and self-hosted faces. Do not invent a fourth brand from a prompt.