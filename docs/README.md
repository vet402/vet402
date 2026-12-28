# docs

Load only what the current task needs. PRODUCT.md and DESIGN.md at the repo root are the glossary and visual contract; they are not duplicated here.

## Load with the task

| Task | File |
|---|---|
| HTTP contract | `openapi.yaml` |
| Env / Vercel | `deployment.md` |
| First curl | `quickstart.md` |
| x402 gate | `x402-integration.md` |
| Buyer questions, one page each | `answers/` |
| MCP | `mcp-setup.md` |
| npm packages | `packages/*/README.md` |
| ETHGlobal / Continuity strategy | `hackathons/README.md` → `hackathons/STRATEGY.md` |
| Grants (vs hackathon freeze) | `hackathons/GRANTS.md` |
| 監査を始める前（どの監査でも） | `audits/CHECKLIST.md` |
| 公開面の事実主張と、その裏付け | `claims.yaml` |
| 事故対応（支出を止める・鍵漏洩・DB 障害） | `INCIDENT_RUNBOOK.md` |
| Paper reproduction notes (x402 attacks vs the public ledger) | `research/five-attacks-on-x402.md` |

## Do not load unless asked

| Why it exists | File |
|---|---|
| Historical security snapshot (2026-08) | `SECURITY_SELF_AUDIT_2026-08.md` |
| Dormant guarantee product | `guarantee-underwriting-design.md` |
| One-off indexer note | `superpowers/specs/` |
| Outbound drafts | `marketing/` |
| Frozen v0.1 requirements | `requirements-v0.1.md` |
| Brand tokens (superseded by DESIGN.md + globals.css) | `brand.md` |
| Operator benchmark runbook | `BENCHMARK_RUNBOOK.md` |
| Optional Foundation notes | `ecosystem-x402-foundation.md` |
