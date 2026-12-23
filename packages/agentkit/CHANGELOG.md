# @vet402/agentkit

## 0.1.2

- Early refusals and `continueFrom` report `paymentState` from an earlier payment for the same method, URL and body when money moved or may still move, instead of `not_paid`. When the method or the body cannot be read, the lookup is by URL.
