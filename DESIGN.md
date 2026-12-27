# vet402: three visual worlds

Do not mix them. A methodology page that looks like a dashboard card grid, or Operate chrome on the home page, is a product error.

## Front page (short sentences, a box that works, 2026-12-27)

The page answers one question for a developer whose agent buys APIs: what can I do here, and what do I press. The first screen holds a two-line heading, one sentence, two buttons, three counts, and a box that searches real sellers. Everything longer is one click down.

Applies to: `/` only. Implementation: `src/app/page.tsx`, `src/app/home-lp.module.css`, `src/components/site/home/HomeTryJob.tsx`. `src/app/home.module.css` now serves only the paste check embedded on `/x402/check-a-seller`. This replaces the 2026-12-09 question and receipt page, which had replaced the 2026-11-21 first screen that was paste-and-check only.

### Order

First screen, `Find. Pay. Prove.` with the setup tabs, `vet402 buys first. Your agent buys next.` with the outcome bar and one live row per verdict, pricing, folded questions, footer groups.

### Layout

- Content width 1200px. Hero is two columns, 1.2fr / 1fr, and one column at 960px and below. No horizontal scroll at 375px.
- Section bands alternate `--bg` and `--surface`, split by 1px lines. Buttons use an 8px radius, and only the box in the hero has a soft shadow.
- Touch targets are 44px or taller on small screens. Input text is 16px or larger.

### Type

Inter carries every word. Fragment Mono is for code. The heading is `clamp(2.25rem, 4.2vw, 3.625rem)`, weight 700, two lines that do not wrap on wide screens. Body text is 15px to 17px.

### Colour

- Greys are neutral (R = G = B) in light and dark, and dark follows `prefers-color-scheme`. Tokens sit on `.lp`.
- The three verdict colours are the only hues: `--verdict-allow`, `--verdict-warn` and `--verdict-block`, each with a `-bg` pair. They are defined once, in `globals.css`. A verdict always shows its word and a mark, so the meaning does not depend on the colour.

### Front page rules

- A section is a one-line heading and at most one sentence. Definitions, limits and the roadmap go in a fold or on another page.
- Counts come from the ledger read. When it cannot be read, the page shows no number. The outcome bar appears only when its four parts add up to the settled total.
- The box calls the API only after a press, never on load, and never pays.
- A BLOCK row shows a shortened seller id and links to its record.
- The only looping motion is the spinner while the box waits for an answer. It and all transitions are off under `prefers-reduced-motion: reduce`.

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

The home page uses the three verdict colours described above. On the rest of the public default surface, colour does not carry verdict meaning. Use shape and wording: filled square = pass/ALLOW, dashed square = WARN/unverified, square with cross = fail/BLOCK (`VerdictShapeMark.tsx`, `Figures.tsx` / `VerdictMark`). Grey ink may repeat; the mark must differ.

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