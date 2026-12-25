## 2026-12-25 Home capabilities, what's new, and receipt layout fixes

- **A**: Receipt L0–L2 values wrap under the label when the receipt column is narrow (`@container` on `.receipt`). `CatalogUsabilityLine` no longer repeats “on record” after the glossary link. Hero copy uses `settledPurchaseClaimLabel` so counts like 18,160 show as `18,000+` while the four ledger counts stay exact.
- **B**: “Before, while, after paying” is a three-column capability grid from `src/lib/site/capabilities.ts` (`SITE_CAPABILITIES`). The three `ENTRY_CARDS` are gone. Every link in a column now sends the same event as its old card (`entry_before_pay`, `entry_while_pay`, `entry_after_pay`). Copy and hrefs match the 2026-12-25 supervisor sheet (17 rows). One column up to 860px, tighter spacing at 360px.
- **C**: `/updates` (“What's new”) from `src/lib/site/updates.ts`. Footer, sitemap, `sitemap-lastmod.json`, and `public/llms.txt` point at it. Home shows the latest three entries and “More updates” under the capability grid.

### Capability rows (feature → code → link)

| Feature (name) | Code / check | href |
|----------------|--------------|------|
| Check a seller | Home paste + paid check flow (`src/app/page.tsx` `#lp-check`, paid check API) | `/#lp-check` |
| Find an API that delivers | `src/components/site/home/FindDelivered.tsx`, `GET /api/v1/paid/find` | `/#lp-find` |
| Match the funds you hold | `find_x402_sellers` pay filters, `tests/find-pay-with.test.ts` | `/docs/mcp#pay-with` |
| Read a payment request | `src/app/api/v1/diagnose`, `src/lib/diagnose/assets.ts` (JPYC / Polygon / Kaia pins) | `/docs/api#get-api-v1-diagnose-url-…` |
| Check a GitHub repository | `src/lib/mcp/check-github-repo.ts` | `/docs/mcp#tools` |
| See your Circle Gateway balance | `src/lib/mcp/gateway-pay-plan.ts` | `/docs/mcp#tools` |
| Check, then pay | `packages/sdk/src/safe-pay.ts` | `/docs/safe-pay` |
| Pay from your agent over MCP | `packages/mcp-server` (`/connect` snippets) | `/connect` |
| Set a spending cap | `safePay` `maxUsd`, MCP `policy-env` session cap | `/docs/safe-pay#rules` |
| Approve in your own wallet | `request_payment_approval`, MCP `#limits` (5 USDC / 15 min) | `/docs/mcp#limits` |
| Stop before a risky wallet signs | `src/lib/approve/wallet-code.ts`, approval page | `/docs/mcp#limits` |
| Avoid paying twice | `safe-pay` guard + `#repeat` docs | `/docs/safe-pay#repeat` |
| Check where the money went | `check_payment_proof`, `POST /api/v1/after-pay` | `/docs/after-payment` |
| Ask the seller for a refund | `refund-basis` on after-pay docs | `/docs/after-payment` |
| Check a receipt yourself | `PURCHASE_RECEIPTS_FROM` in `purchase-receipt.ts` | `/docs/receipts#verify` |
| Get an email when a seller changes | `FREE_PLAN_SELLER_CHANGE_ALERTS_LIMIT` | `/dashboard/lists` |
| Read the purchase ledger | Observatory methodology CC BY 4.0 export copy | `/observatory` |

### What's new dates (PR → merge → Vercel success UTC)

| PR | merge commit | Vercel success (UTC) | `SITE_UPDATES.date` |
|----|--------------|----------------------|---------------------|
| #603 | `dc071b40b4726b77a055e776dfd48404befdccc3` | 2026-12-24T15:05:10Z | 2026-12-24 |
| #592 | `2e4f84d2c4ededb469efd35719ffa7e1c56960fa` | 2026-12-24T03:16:58Z | 2026-12-24 |
| #571 | `5eb19044cb974d3929edf2cf64640a3d3ab4bf8d` | 2026-12-23T02:30:44Z | 2026-12-23 |
| #584 | `646e53243df5b4e3e0c4b315ccdb2c85e44d4112` | 2026-12-23T21:38:55Z | 2026-12-23 |
| #576 | `c2349712067630ac9355e1fe1ab0c551631e9131` | 2026-12-23T05:46:04Z | 2026-12-23 |
| #562 | `b298c40b1d9267e60f780aa988e3c4928c75a6c3` | 2026-12-22T14:35:42Z | 2026-12-23 (flag day) |
| #570 | `94f4b1ff433600fcf300b0202e7abd1d4636f877` | 2026-12-23T00:16:30Z | 2026-12-23 |
| #559 | `d12a6f587dd62f92a5d206e19014999956f60432` | 2026-12-22T14:19:43Z | 2026-12-22 |
| #558 | `93ec6504ee49a8d1d63987cbe559fe671d4c7670` | 2026-12-22T14:19:02Z | 2026-12-22 |
| #495 | `7ac805c6881e3a9cb3fb9171d6684831b33247aa` | 2026-12-18T21:45:39Z | 2026-12-18 |
| #494 | `eb16029f94d69fcee9a0fa924f9a8b5842da4ac5` | 2026-12-18T11:07:23Z | 2026-12-18 |
| #473 | `f381d6a270617cc20d7db4398f0de005568724f4` | 2026-12-16T12:07:56Z | 2026-12-16 |
| #453 | `b3034b671a2829c126d8939ea9312e0cacdf9e7e` | 2026-12-13T10:10:28Z | 2026-12-13 |

PR numbers are not rendered on `/updates`; they are recorded here for operators only.

### Tests touched by this handoff

- `tests/site-capabilities.test.ts`, `tests/site-updates.test.ts` (copy, hrefs, anchors, 160-char cap, no direct `/api/` links)
- `tests/home-density.test.ts`, `tests/lp-first-screen.test.ts` (home layout)
- `tests/sitemap-lastmod.test.ts` (lastmod keys for `/` and `/updates`)