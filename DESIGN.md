# vet402: three visual worlds

Do not mix them. A methodology page that looks like a dashboard card grid, or Operate chrome on the home page, is a product error.

## Front page (monochrome)

Neutral greys only (R = G = B). Light and dark follow `prefers-color-scheme`. Inter (`next/font/google`, `--font-inter`) carries words. Fragment Mono (`--font-fragment`, self-hosted) is only for hosts, transaction strings, and numeric cells in tables. Martian appears on the wordmark in the local top bar only.

Applies to: `/` only. `SiteChrome` hides the shared header and footer on `/` only. Implementation: `src/app/page.tsx`, `src/app/home.module.css`. The home first screen is paste-and-check only (2026-11-21): one `h1`, one lede, the URL field and Check as the primary action, purchase card and four counts with `readAt`, then entry links below the fold.

### Tokens (`home.module.css`, on `.lp`)

Light default:

| Token | Value |
| --- | --- |
| `--lp-bg` | `#ffffff` |
| `--lp-surface` | `#f7f7f7` |
| `--lp-ink` | `#000000` |
| `--lp-ink-2` | `#333333` |
| `--lp-ink-3` | `#5c5c5c` |
| `--lp-ink-4` | `#6e6e6e` |
| `--lp-rule` | `#dedede` |
| `--lp-rule-soft` | `#ededed` |
| `--lp-btn-bg` | `#000000` |
| `--lp-btn-ink` | `#ffffff` |
| `--lp-focus` | `#000000` |

Dark (`prefers-color-scheme: dark`): same greys as the table in `home.module.css` (`--lp-bg` `#090909`, inks through `#8f8f8f`, rules at low white alpha).

### Front page rules

Colours stay R = G = B greyscale with no accent hue. Mono only on hosts, transactions, and table numbers. Capability rows label shipped work **Live** and planned work **Coming**.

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