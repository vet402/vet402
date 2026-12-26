## 2026-12-25 find-fit SDK and MCP

`quoteFindAndBuy` and `buyFindAndBuy` call `GET /api/v1/find` with `pay_network`, `pay_asset`, `call=plain_get`, and `max_usd` (decimal string from the micro cap, no floats). When the response is not HTTP 200 or `call` is not `plain_get`, the SDK returns `find_unavailable` and does not retry without those filters.

- Up to three seller URLs are tried (`MAX_FIND_BUY_CANDIDATES` 3). Shared logic lives in `findBuyCandidates`.
- Quotes now skip 402 accepts that are not Base USDC, same as buy without a quote id.
- Empty find lists still use `find_empty`. When the API sends `left_out`, the SDK and MCP copy it on the result and use it for the empty hint (input or GET issues vs over cap).
- `findAndPay` (0.11) is unchanged.

Needs a server that echoes `call=plain_get` on filtered find responses.