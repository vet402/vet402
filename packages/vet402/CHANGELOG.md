# Changelog

## 0.1.11

- Split request-sourced payment config into static audit rules `payto_from_request` and `price_from_request`, with catalog alias `pricing_from_request` for older SARIF rule ids.
- Improve request taint tracking (typed destructuring, object spread into accepts) and avoid flagging catalog table lookups keyed by request fields.
- Map retired SARIF rule id `pricing_from_request` via successor rule `deprecatedIds` and exported filter helpers (`expandAuditRuleFilter`, `auditFindingMatchesRule`). Fix rename destructuring, multiline destructuring, and spread detection limited to accepts.