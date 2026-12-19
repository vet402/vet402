# 2026-09 submission

These paragraphs were in `README.md` and `SKILL.md`. They describe the npm releases at the 2026-09 submission. They are not the tool counts in this repository now.

## README.md (Install)

> **On npm since 2026-09-12 (06:41 UTC, the day before the 2026-09-13 16:00 UTC deadline).** `@vet402/sdk` is 0.6.0 (published 06:41:38 UTC) and exports `payOrRefuse`; `@vet402/mcp-server` is 0.3.0 (06:45:12 UTC) and answers `tools/list` with 7 tools, `pay_if_trusted` among them. The releases that stood through the window contained neither: the `@vet402/sdk@0.5.0` tarball (2026-08-25) ships `index` and `spend-guard` only, and `@vet402/mcp-server@0.2.0` (2026-08-24) answers `tools/list` with 5 tools. Publishing is not part of the claimed work; what is judged is the clone, not the tarball. To read or run this window's code from source, clone this repository and build from `packages/` ([`SKILL.md`](../../SKILL.md) → *Install*).

## SKILL.md (Install)

`@vet402/sdk@0.6.0` and `@vet402/mcp-server@0.3.0` have been on npm since 2026-09-12 (06:41 UTC, the day before the deadline). `npm i @vet402/sdk@0.6.0` gives `payOrRefuse`, and `npx -y @vet402/mcp-server@0.3.0` answers `tools/list` with 7 tools including `pay_if_trusted`. The releases that stood through the window had neither: 0.5.0 (2026-08-25) ships `index` and `spend-guard` only, and 0.2.0 (2026-08-24) answers `tools/list` with 5 tools.

## SKILL.md (Scope notes — npm publish)

Done 2026-09-12, the day before the deadline; the clone is what is judged: `@vet402/sdk@0.6.0` carries `payOrRefuse` and `@vet402/mcp-server@0.3.0` carries `pay_if_trusted` (7 tools). The window's releases, 0.5.0 and 0.2.0, carried neither.
