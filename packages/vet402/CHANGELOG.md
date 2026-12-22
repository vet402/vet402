# Changelog

## 0.1.11

- `audit --advisories` compares the x402 package versions in your lockfiles with the advisories published on OSV. Without the flag the command makes no such request.
- Each audit finding carries `whatHappens`, one sentence on the effect of the matched line.
- Fewer false matches. `testnet_left_in_config` counts settings and server registration, and leaves out imports, comments, log text, types and lookup tables. `facilitator_verify_ignored` reads `is_valid` and results handed back to the caller. `nonce_reuse_unprotected` leaves out the definition of `settle`. `eip712_extra_missing` reads written lists of terms.
- Split request-sourced payment config into static audit rules `payto_from_request` and `price_from_request`, with catalog alias `pricing_from_request` for older SARIF rule ids.
- Improve request taint tracking (typed destructuring, object spread into accepts) and avoid flagging catalog table lookups keyed by request fields.
- Map retired SARIF rule id `pricing_from_request` via successor rule `deprecatedIds` and exported filter helpers (`expandAuditRuleFilter`, `auditFindingMatchesRule`). Fix rename destructuring, multiline destructuring, and spread detection limited to accepts.