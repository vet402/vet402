# @vet402/agentkit

## 0.1.2

- Early refusals and `continueFrom` no longer answer `not_paid` while an earlier payment for the same request went through without an answer, or may still go through. `paymentState` reports that earlier payment. This covers payments from the last 24 hours. Without a wallet address, an earlier payment to the same URL counts.
