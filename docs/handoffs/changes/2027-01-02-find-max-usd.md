## 2027-01-02 Listing max_usd without pay_network

Free GET /api/v1/find and MCP find_x402_sellers accept `max_usd` without `pay_network`. A listing stays when its `price_usd` is readable and at most the cap, and its last delivered purchase did not cost more. When the amounts of past purchases cannot be read, the answer says so in `max_usd_note`. The cap runs before `limit`. Paid find and `call=plain_get` behavior is unchanged.
