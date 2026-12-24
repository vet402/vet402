## 2026-12-25 Home capabilities, what's new, and receipt layout fixes

- **A**: Receipt L0–L2 values wrap under the label when the receipt column is narrow (`@container` on `.receipt`). `CatalogUsabilityLine` no longer repeats “on record” after the glossary link. Hero copy uses `settledPurchaseClaimLabel` so counts like 18,160 show as `18,000+` while the four ledger counts stay exact.
- **B**: “Before, while, after paying” is a three-column capability grid from `src/lib/site/capabilities.ts` (`SITE_CAPABILITIES`). Legacy `ENTRY_CARDS` / `entry_*` TrackedLinks removed.
- **C**: `/updates` (“What's new”) from `src/lib/site/updates.ts`. Footer, sitemap, `sitemap-lastmod.json`, and `public/llms.txt` point at it. Home shows the latest three entries and “All updates” under the capability grid.