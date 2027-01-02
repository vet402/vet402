## 2027-01-02 Last delivered purchase paid amount on free find

Free `GET /api/v1/find` and MCP `find_x402_sellers` now add `last_delivered_paid_usd` on rows with a last delivery in the window, using the same purchase as `last_delivered_at` and `last_delivered_network`. `price_usd_note` appears when listed price and that paid amount differ.