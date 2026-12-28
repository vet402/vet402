# vet402: three visual worlds

Do not mix them. A methodology page that looks like a dashboard card grid, or Operate chrome on the home page, is a product error.

## Front page (one working box, 2026-12-27)

The page tells a developer whose agent buys APIs what vet402 does, and lets them try it at once. The first screen holds a two-line heading, one sentence, three counts, two buttons, and a box that searches real sellers. Everything longer is one press down.

Applies to: `/` only, which draws its own bar and footer. Implementation: `src/app/page.tsx`, `src/app/home-lp.module.css`, `src/components/site/home/*`, copy in `src/lib/home/lp-copy.ts` and `src/lib/og/home-copy.ts`. `src/app/home.module.css` now serves only the paste check embedded on `/x402/check-a-seller`. This replaces the 2026-12-09 question and receipt page, which had replaced the 2026-11-21 first screen that was paste-and-check only.

### Order

First screen, `One integration, from search to proof.` with six stages and the setup tabs, `vet402 buys first. Your agent buys next.` with the flow, one live row per verdict, the outcome bar and `What vet402 does not do`, pricing, developer details, footer.

### Layout

- The hero is two equal columns from 769px up and one column at 768px and below. No sideways page scroll from 320px up.
- Panels use a 1px line and a 10px to 16px radius. The answer card in the box tilts with a mouse on wide screens. Static cards stay still.
- At 768px and below, targets are 44px or taller, input text is 16px, and the comparison column of the six stages stays folded behind a `+` button.
- Code never breaks inside a token. It scrolls sideways in its own box.

### Type

Geist carries every word. JetBrains Mono is for code, hosts, counts, prices and times. Both are self-hosted through `next/font`. The heading has a line height of 1.16 and two lines that do not wrap.

### Colour

- Greys are neutral (R = G = B) in light and dark, and dark follows `prefers-color-scheme`.
- The three verdict colours are the only hues: `--lp-allow`, `--lp-warn` and `--lp-block`, each with `-bg` and `-line`. They are defined once, in `globals.css`. A verdict always shows its word, so the meaning does not depend on the colour.
- The light that crosses the answer card is painted behind the text.

### Front page rules

- Counts come from the ledger read. When it cannot be read, the page shows no number. The outcome bar appears only when its four parts add up to the settled total.
- The box opens with a live search result the server read, and only when that result is ALLOW and at most one hour old. Otherwise it opens with the latest delivered purchase.
- The browser calls the API after a press, or when the address carries a job. The page never pays.
- The card shows one short reason. The sentences of the API sit in the fold under it, unshortened.
- A BLOCK row shows a shortened seller id, without its host.
- The footer always carries "If a check cannot be verified, do not pay." with the status link.
- What vet402 does not do is written once, in its own block.
- Loops, tilt and transitions stop under `prefers-reduced-motion: reduce`, and the loops and tilt also stop at 768px and below.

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