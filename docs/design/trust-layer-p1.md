# Trust layer Phase 1 (P1a) design notes

## Spec vs code (from review_vouch.out / review_protect.out)

| Topic | Spec claim | Code (this branch) | Disposition |
|-------|------------|-------------------|-------------|
| `protect_outcomes` + bridge | Blocker: missing | Added SQL, schema, POST/GET routes | P1a |
| `vet402-trust-keys.json` | 404 on prod | The keys of `vet402-keys.json`, each with `keyId` and `publicKey` added (bridge contract) | P1a |
| D-1 decide/find blend | Blocker | `evidence.ts` + `config.ts` only; not wired | **P1b** |
| MCP `get_agent_trust_profile` | Blocker | Not added | **P1b** |
| `safe_pay_plan` protect block / 6 states | Blocker | P1-3 (`safe-pay-plan-protect.ts`, flag-gated) | **P1c done** |
| `next_action` object, find filters | Major | Not touched | **P1b–P1c** |
| KPI protect volume | Blocker (no lite prod) | SQL views; volume null until data | P1a measure |
| TY line refs | Wrong line numbers | Use frozen `types.ts` 561–568, BRIDGE 575 | Doc only |
| Tool list order in spec §2.1 | TOOLS file order | Production MCP lists `find` first | Doc only |

## Deferred to P1b

- `decide.ts` / `rules.ts` / `reason-codes.ts` Protect verdict adjustments
- `find/rank.ts` second key `protect_adjusted_lower_bound`
- MCP `get_agent_trust_profile`, `GET /api/v1/agent-trust`
- Wiring `aggregateProtectEvidence` with live `buildAffiliatedListsState` on request paths (P1a ships the lists module and evidence hook only)
- Calling `aggregateProtectEvidence` from live decision/find paths

## P1c (P1-3) shipped surface

- `SAFE_PAY_PLAN_PROTECT_ENABLED` (default false): `protect` + `next_action` on `safe_pay_plan`
- `POST /api/v1/safe-pay/protect-eligibility` (503 `E_PROTECT_UNAVAILABLE` when `protect_mode=require`)
- `src/lib/protect/batch-fee.ts`, registry snapshot loader, six-state evaluator

## Still deferred

- `protect_pay` execution lives in `@vet402/sdk` / Protect (not this repo)

## P1a shipped surface

- `/.well-known/vet402-trust-keys.json`, `/.well-known/agent.json` → agent-card
- `protect_outcomes`, `protect_outcome_payers_internal`, `funnel_events`
- `POST /api/v1/protect-bridge/outcomes`, `GET /api/v1/protect-bridge/trust`
- `src/lib/protect/evidence.ts` (pure aggregation)
- `src/lib/protect/payer-resolve.ts` + cron route (not in `vercel.json`)

### Payer resolve cron activation

The `GET /api/cron/protect-payer-resolve` handler calls `runProtectPayerResolveBatch()` without an RPC client today, so each run logs a structured skip (`reason: rpc_unconfigured`) and does not touch outcomes. Enable production payer resolution only when all of the following hold:

- A read-only chain RPC is injected into the worker (not wired in P1a cron).
- `VET402_PAYER_HASH_SECRET` is set to at least 32 bytes (otherwise the worker skips and writes no `protect_outcome_payers_internal` rows).
- Protect M55 is live in production and bridge ingest is filling `protect_outcomes`.
- Discovery `client_usage_daily` routes; MCP `mcp:safe_pay_plan` count; funnel events
- `scripts/sql/kpi-trust-layer.sql`