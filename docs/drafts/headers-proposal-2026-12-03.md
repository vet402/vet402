# HTTP security headers proposal (eval P1-12, 2026-12-03)

This is a draft. Nothing here deploys until vet402 department review and explicit deploy approval.

## Live baseline (one fetch)

Fetched **2026-12-03 19:05 JST** (2026-12-03 10:05:33 GMT) with `curl -sI https://vet402.com/` (single request).

| Header | Value on production |
| --- | --- |
| `content-security-policy` | `default-src 'self'; script-src 'self' 'nonce-…' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; frame-src 'none'; frame-ancestors 'none'; form-action 'self'; base-uri 'self'; object-src 'none'` |
| `strict-transport-security` | `max-age=63072000; includeSubDomains; preload` |
| `x-frame-options` | `DENY` |
| `x-content-type-options` | `nosniff` |
| `referrer-policy` | `strict-origin-when-cross-origin` |
| `permissions-policy` | `camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()` |
| `cross-origin-opener-policy` | *(absent)* |
| `cross-origin-resource-policy` | *(absent)* |

## Diff vs branch (this eval slice)

| Header | Production | After deploy of evB commit | Notes |
| --- | --- | --- | --- |
| `Cross-Origin-Opener-Policy` | absent | `same-origin` | **In code diff** — see verification below |
| `Cross-Origin-Resource-Policy` | absent | *(unchanged)* | **Proposal only** — cross-origin API/CORS impact not verified in CI |
| `Content-Security-Policy` `style-src` | `'unsafe-inline'` | `'unsafe-inline'` | **Proposal only** — many React `style={{…}}` usages; nonce for style not wired in Next.js yet |

## Applied in code (verified)

### `Cross-Origin-Opener-Policy: same-origin`

**Impact check (repo, 2026-12-03):** Public pages open third-party targets with `rel="noopener noreferrer"` (and often `target="_blank"`). Repository search found no `window.open`, no cross-origin `postMessage` UI flows, and `connect-src 'self'` in CSP. Wallet or OAuth popups that need `window.opener` across origins are not part of the shipped UI.

**Risk if wrong:** Rare flows that relied on `window.opener` to a payment or OAuth popup would break. None identified in source.

**Deploy note:** Header is set in `next.config.ts` `headers()` catch-all, same path as HSTS.

## Proposed, not in code

### CSP: replace `style-src 'unsafe-inline'`

**Current:** `src/proxy.ts` sets `style-src 'self' 'unsafe-inline'` because Next.js RSC and several components use inline `style` attributes (e.g. dashboard progress bar, OG image layout, figures).

**Options:**

1. **`style-src-attr 'unsafe-inline'`** with **`style-src 'self'`** only for `<style>` blocks — requires auditing `<style>` tags and hashed allowlist for any static blocks.
2. **Style nonces** — Next.js does not yet thread a style nonce the way script nonces are threaded; would need middleware + custom components.
3. **Remove inline styles** — migrate React `style={{}}` to CSS modules or classes (large UI diff).

**Compatibility concerns:** OGP image routes (`src/lib/og/og-card.tsx`) rely on inline styles for ImageResponse layout; `unsafe-inline` removal without a separate CSP for `/api/og` or similar would break card generation.

**Recommendation:** Keep `'unsafe-inline'` on `style-src` until a targeted migration plan exists. Revisit when inline-style inventory is under ~5 call sites or Next ships first-class style nonces.

### `Cross-Origin-Resource-Policy`

| Value | Upside | Downside |
| --- | --- | --- |
| `same-origin` | Blocks cross-origin no-cors reads of HTML/JSON | May interfere with future `Access-Control-Allow-Origin: *` on public GET APIs (eval P2-11) when combined with browser CORP checks |
| `same-site` | Softer than `same-origin` | Still blocks arbitrary third-party embeds of images/fonts |
| `cross-origin` | Allows embeds | Weakest isolation |

**Recommendation:** Do not set CORP globally until public GET CORS (item 11) is merged and checked in staging with real cross-origin `fetch` from a test page. If needed, set CORP per route in `next.config.ts` (static assets `same-origin`, public JSON `cross-origin` or omit).

## Acceptance mapping (item 12)

| Criterion | Status on branch |
| --- | --- |
| Table of live vs proposed headers | This file + handoff table |
| Impact notes for inline style, OGP, embeds, public API | Above sections |
| Only verified changes in code | COOP only (`next.config.ts`) |
| Deferred changes with reasons | CORP (CORS interaction); CSP style (inline style surface) |