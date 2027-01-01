## 2027-01-02 The check answer says on how many hosts the recipient is listed

- New `pay_to_hosts` on GET/POST check, batch check, and MCP `check_x402_seller` when the aggregated host count for this listing pay_to is at least two. Omitted when the table is not ready or the count is below two.
- The count reads `x402_endpoints`. Servers share one result for six hours, and a check answers before a rebuild ends. A host is counted the way the seller pages count it, without the port.
- Recommendation, reason codes, ranking, rules version, signatures, and receipts are unchanged.
- The count is a fact about listings. Marketplaces and hosted stores share one recipient across hosts.

verified: unit, integration
