## 2026-12-28 legal pages: wording follows the current code

- **Dates and method**: the privacy policy and `/usage/monthly` say batch check answers are counted since 2026-12-26, and the presign form is `POST /api/v1/check/presign`.
- **Verify**: `tests/decision-usage.test.ts`, `tests/legal-r4-disclosures.test.ts`, `tests/legal-pmf85-1116.test.ts`, `tests/claims-registry.test.ts`.
- **Home page view source**: `lp_view` takes the `utm_source` name when it is in `src/lib/site/utm-sources.ts`. The browser and `/api/v1/site-events` check the same list. The name goes into the `source` column of `site_events_daily`. `page_view` and the other events keep the referring site. Verify: `tests/site-events.test.ts`.
- **Privacy, Terms and Legal Notice**: the lists of stored rows, emails, digests, retention, chain services and payment methods follow the current code. The Dexter and Robinhood Chain rows read `rwaUsdgLaneOpen()`, and the paid routes on the Legal Notice read `paidCheckRails()`. Prices, refunds and free limits are unchanged. Verify: `tests/legal-facts-1228.test.ts`.
- **Revision dates**: one line, `LEGAL_REVISION_DAY` in `src/lib/legal/document-dates.ts`, sets the date on the three pages and in the sitemap. It is 2026-12-29. Set it to the UTC day the pages go live.
