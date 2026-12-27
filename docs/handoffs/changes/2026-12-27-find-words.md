## 2026-12-27 find: 43 listed uses on path and description

- **What**: `GET /api/v1/find`, paid find, and MCP `find_x402_sellers` read a closed table of 43 uses (news, company, email check, DNS, gas price, and others). A listing matches only when its URL path and seller description both name the use. Legacy action and object jobs are unchanged. Rules version `2026-12-27.1`.
- **Surfaces**: `FIND_RULE`, observatory methodology `#find-ranking`, OpenAPI, listings generate output, empty find responses include `known_jobs`.
- **Tests**: `tests/find-words.test.ts`, `tests/find-words.pg.test.ts`, and updates to job-term tests for summarize and rules_version at `as_of`.