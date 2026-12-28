# I paid an x402 API and got no response. What do I do?

Do not pay again yet: a timeout, a 500 or a second 402 does not prove that the first payment failed. Find the transaction hash, check on the chain whether the money moved, then ask the seller for the result or a refund.

## 1. Find the transaction hash

Look for the `PAYMENT-RESPONSE` header (`X-PAYMENT-RESPONSE` in x402 v1) on the seller's answer, also when that answer is an error. The value is base64 JSON. This sample is one of vet402's own purchases:

```bash
echo 'eyJzdWNjZXNzIjp0cnVlLCJuZXR3b3JrIjoiZWlwMTU1Ojg0NTMiLCJ0cmFuc2FjdGlvbiI6IjB4OTdmYWZjNWVhMTI2MDgwYTk3MGFlZWEyYzRiYmRmNjU4ZTBkMjUxOGNjYThlODNjMjNhMjhlMzM0MWY0Y2U2NyJ9' | base64 -d | python3 -m json.tool
```

If you have no header, open your wallet's history around that time and look for a transfer to the `payTo` address of the 402. If there is none, [check the signed payment itself](./x402-timeout-safe-retry.md).

## 2. Ask whether the money moved

A block explorer answers this. vet402 also reads the transaction and compares the recipient with the seller's listing, with no key and no wallet:

```bash
curl -sL -X POST https://vet402.com/api/v1/after-pay \
  -H 'content-type: application/json' \
  -d '{"network":"eip155:8453","transaction":"0x97fafc5ea126080a970aeea2c4bbdf658e0d2518cca8e83c23a28e3341f4ce67","url":"https://api.exa.ai/search","method":"POST"}'
```

Replace the hash, the URL and the method with yours. As it stands the command answers `find_your_hash`, because that payment belongs to vet402.

Whatever value `summary.do` has, do not pay again yet. The value tells you what to do in the meantime:

| `summary.do` | `summary.money.moved` | Next step |
| --- | --- | --- |
| `do_not_pay_again` | `yes` | Confirm the sender is your wallet, then go to step 3 |
| `do_not_pay_again_yet` | `unknown` | Not found or not readable so far. Ask again in 30 seconds with the same hash |
| `do_not_pay_again_yet` | `no` | That transaction failed. The signature may still be usable until it expires, so [check it](./x402-timeout-safe-retry.md) |
| `find_your_hash` | `yes` | You sent a hash of one of vet402's purchases. Look for your own |
| No answer, or an error | | Nothing was checked. Use the block explorer |

## 3. Get the result or the money back

First look at what you already have. A `202 Accepted` can have a job URL in its body, and the result may be waiting there.

If the money moved and there is no result, write to the seller with the transaction hash, the URL, the time, and the status code you got. `refund_basis.summary` in the vet402 answer is a plain statement of the payment that you can paste.

An x402 `exact` payment is an ordinary transfer once it settles. Neither the protocol nor vet402 can reverse it, so a refund depends on the seller. [x402 refunds](https://vet402.com/x402/refunds) covers the other schemes.

## What vet402 has not checked

- The response you received. vet402 sees the transaction, and you are the one who saw the answer.
- Whether your signature has expired. `after-pay` starts from a transaction, which is why none of its answers clears you to pay again.
- Whose fault it was. A request the seller could not parse can also end in a charge.

I run vet402. A block explorer is enough for step 2 if you prefer to leave it out.

## Measured

As of 2026-12-28 at 20:14 UTC vet402 had 18,776 settled purchases on record since it began buying:

- 17,289 brought content back.
- 137 settled and brought nothing usable, for example a 5xx or an empty body.
- 969 ended in a 4xx after payment, where the request itself may have been wrong.
- 381 had an outcome vet402 did not see, such as a timeout or a 202 it could not follow to a result.

In 1,572 of the 18,776, the answer carried no settlement receipt and vet402 found the transfer on the chain later. A missing receipt is a poor reason to conclude that nothing was paid. Current totals are in [`l1` of the public state](https://vet402.com/api/v1/observatory/state).

For a specific error text, see [x402 payment errors](https://vet402.com/errors).
