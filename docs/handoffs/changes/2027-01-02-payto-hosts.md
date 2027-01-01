## 2027-01-02 The check answer says on how many hosts the recipient is listed

- New `pay_to_hosts` on GET/POST check, batch check, and MCP `check_x402_seller` when the aggregated host count for this listing pay_to is at least two. Omitted when the table is not ready or the count is below two.
- Aggregation reads `x402_endpoints` only, caches in-process for six hours, and never blocks the check path on a slow rebuild.
- Recommendation, reason codes, ranking, rules version, signatures, and receipts are unchanged.
- The count is a fact about listings. Marketplaces and hosted stores share one recipient across hosts.

verified: unit, integration
