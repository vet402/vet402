## 2027-01-03 SDK parts that are not exported yet: three small fixes

- `hire-by-name`: a clock up to five seconds behind the newest hold opens and signs at the time of that hold. Further behind it is still `clock_invalid`.
- `one-approval`: when vet402 lists one URL and payee twice, the more cautious verdict stands, whatever the order.
- `scored-buyer`: a question about a day on which the European Central Bank publishes no rates is `not_a_bank_day`. It used to read `date_mismatch`, like a wrong answer from the shop.
