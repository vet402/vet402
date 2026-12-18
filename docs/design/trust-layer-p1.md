# Trust layer Phase 1 (P1a) design notes

## Spec vs code (from review_vouch.out / review_protect.out)

| Topic | Spec claim | Code (this branch) | Disposition |
|-------|------------|-------------------|-------------|
| `protect_outcomes` + bridge | Blocker: missing | Added SQL, schema, POST/GET routes | P1a |
| `vet402-trust-keys.json` | 404 on prod | Alias of `vet402-keys.json` | P1a |
| D-1 decide/find blend | Blocker | `evidence.ts` + `config.ts` only; not wired | **P1b** |
| MCP `get_agent_trust_profile` | Blocker | Not added | **P1b** |
| `safe_pay_plan` protect block / 6 states | Blocker | Not touched (`tools.ts`) | **P1c** |
| `next_action` object, find filters | Major | Not touched | **P1b–P1c** |
| KPI protect volume | Blocker (no lite prod) | SQL views; volume null until data | P1a measure |
| TY line refs | Wrong line numbers | Use frozen `types.ts` 561–568, BRIDGE 575 | Doc only |
| Tool list order in spec §2.1 | TOOLS file order | Production MCP lists `find` first | Doc only |

## Deferred to P1b

- `decide.ts` / `rules.ts` / `reason-codes.ts` Protect verdict adjustments
- `find/rank.ts` second key `protect_adjusted_lower_bound`
- MCP `get_agent_trust_profile`, `GET /api/v1/agent-trust`
- L-12 / L-8 machine lists for affiliated exclusion beyond row flag
- Calling `aggregateProtectEvidence` from live decision/find paths

## Deferred to P1c

- `safe_pay_plan` protect object, batch fees, SDK handoff
- `protect_pay` funnel completion (tool not in this repo)

## P1a shipped surface

- `/.well-known/vet402-trust-keys.json`, `/.well-known/agent.json` → agent-card
- `protect_outcomes`, `protect_outcome_payers_internal`, `funnel_events`
- `POST /api/v1/protect-bridge/outcomes`, `GET /api/v1/protect-bridge/trust`
- `src/lib/protect/evidence.ts` (pure aggregation)
- `src/lib/protect/payer-resolve.ts` + cron route (not in `vercel.json`)
- Discovery `client_usage_daily` routes; MCP `mcp:safe_pay_plan` count; funnel events
- `scripts/sql/kpi-trust-layer.sql`