## 2026-12-27 find: 42 listed uses on path and description

- **What**: `GET /api/v1/find`, paid find, and MCP `find_x402_sellers` read a closed table of 42 uses (news, company, email check, DNS, gas price, and others) in `src/lib/find/topics.ts`. A listing matches only when its URL path and seller description both name the use. Jobs that name only an action or object keep their results. Rules version `2026-12-27.1`.
- **Read**: a job with a use takes one SQL read on the URL path (`pathRegexOfUse`), up to 500 rows. Other jobs keep one read per word.
- **Surfaces**: `FIND_RULE`, observatory methodology `#find-ranking`, OpenAPI, generated listings. Empty answers include `known_jobs`.
- **Tests**: `tests/find-words.test.ts`, `tests/find-words.pg.test.ts`, `scripts/test-mutations-find-words.mjs`. `tests/fixtures/find-words-legacy-order.json` holds the order the previous code gave for 20 jobs.
