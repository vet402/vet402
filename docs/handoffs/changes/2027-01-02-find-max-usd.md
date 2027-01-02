## 2027-01-02 Listing max_usd without pay_network

Free GET /api/v1/find and MCP find_x402_sellers accept `max_usd` without `pay_network`. Rows stay when `price_usd` is readable and at most the cap, and when `last_delivered_paid_usd` is too when present. The cap runs before `limit`. Paid find and `call=plain_get` behavior is unchanged.