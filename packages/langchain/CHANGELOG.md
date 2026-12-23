# @vet402/langchain

## 0.1.2

- Early refusals and `continueFrom` report `paymentState` from an earlier payment for the same URL (`findEarlierPayment` from `@vet402/sdk`) instead of `not_paid` when money moved or may still move.
- The default wait for a fetch that carries a payment is 120 seconds (`paidFetchTimeoutMs`), up from 30 seconds when `fetchTimeoutMs` was reused.