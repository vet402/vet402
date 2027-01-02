## 2027-01-02 Show what the last delivered purchase cost in find

Free find and the MCP tool find_x402_sellers now give `last_delivered_paid_usd` on a row with a delivered purchase in the window. It is the amount of the same purchase as `last_delivered_at` and `last_delivered_network`, and it is left out when the asset is not a dollar token.
`price_usd` is the price in the seller's listing. When the two differ on a row, the answer carries `price_usd_note`. Paid find is the same as before.
