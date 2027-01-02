## 2027-01-03 vet402BeforePay stops on a missing URL, and three small fixes in parts not exported yet

- `hire-by-name`: a clock up to five seconds behind the newest hold opens and signs at the time of that hold. Further behind it is still `clock_invalid`.
- `one-approval`: when vet402 lists one URL and payee twice, the more cautious verdict stands, whatever the order.
- `scored-buyer`: a question about a day on which the European Central Bank publishes no rates is `not_a_bank_day`. It used to read `date_mismatch`, like a wrong answer from the shop.
- `vet402BeforePay` with `onLookupError: "refuse"` stops with `url_not_looked_up` when `resource` is missing or is not an absolute URL. Local URLs, MCP tool names and the default setting are unchanged.
