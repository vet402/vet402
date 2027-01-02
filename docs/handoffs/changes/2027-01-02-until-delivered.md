## 2027-01-02 Decide the next purchase after a shop did not deliver

- `packages/sdk/src/until-delivered/plan.ts` has one pure function, `planNext`. It takes one job with a budget, the shops tried so far and a ranked list of shops, and returns `buy`, `wait`, `done`, `stop` or `ask_human`.
- It buys from the next shop only when every earlier payment is settled as not paid, refunded with a final transfer, or not refundable and counted as spent.
- One delivered attempt finishes the job. Without one, a payment or refund whose state is not known goes to a person, and nothing is bought meanwhile.
- A price over the remaining budget or over the cap of one call is never bought. When two attempts name the same refund transfer, no amounts are given, and a person is asked unless an attempt was delivered.
- No page, command or server uses it yet.
