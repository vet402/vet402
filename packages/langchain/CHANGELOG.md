# @vet402/langchain

## 0.1.2

- Early refusals and `continueFrom` report `paymentState` from an earlier payment for the same wallet, method, URL and body when money moved or may still move, instead of `not_paid`. With `network` set, only payments on that chain are looked up. When the method or the body cannot be read, the lookup is by URL.
- The default wait for a fetch that carries a payment is 120 seconds (`paidFetchTimeoutMs`), up from 30 seconds when `fetchTimeoutMs` was reused.
