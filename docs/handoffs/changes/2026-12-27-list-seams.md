## 2026-12-27 Protect の2つの口も同じブロック名簿を使う

- `runSafePayProtectEligibility` applies the shared manual list after a neutral `checkSellerBundle`, matching MCP `safe_pay_plan` (`applyManualListToCheckSellerOutput` with sibling and alternative wallets). Keyless callers see operator-wide global blocks only.
- `buildAgentTrustProfile` batches manual list wallet lookups once per request, then re-decides listed observatories with `operatorBlacklist: true`. Aggregate `overall_verdict` includes operator blacklist `BLOCK` listings.
- `POST /api/v1/safe-pay/protect-eligibility` returns `503` with `E_UNAVAILABLE` when the block list cannot be read (same wording as other unavailable checks). MCP `get_agent_trust_profile` still surfaces `temporarily_unavailable` on failure.