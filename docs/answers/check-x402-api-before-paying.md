# How do I check if an x402 API is legit before paying?

Call the URL once without paying and read the price, network and recipient in its 402 answer. Then look up whether content came back when someone else paid that URL, and sign when the record and the 402 agree.

## 1. Read the terms, pay nothing

This works on any x402 v2 seller and does not involve vet402. A seller that takes GET needs neither `-X POST` nor `-d`.

```bash
curl -s --max-time 20 -D - -o /dev/null -X POST 'https://api.exa.ai/search' -H 'content-type: application/json' -d '{"query":"x402"}' \
  | grep -i '^payment-required:' | cut -d' ' -f2 | tr -d '\r' | base64 -d | python3 -m json.tool
```

Each entry of `accepts` is one way to pay. Look at five fields: `payTo`, `asset`, `network`, `amount` and `scheme`. USDC on Base has 6 decimals, so `"amount": "7000"` is 0.007 USDC. If the command prints an error, the seller sent no such header. Older v1 sellers put the terms in the body.

## 2. Look up what happened when vet402 paid

vet402 buys from x402 sellers with its own money and keeps the result of each purchase. The lookup needs no key ([free limits](../../README.md#try-in-30-seconds)).

```bash
curl -sG 'https://vet402.com/api/v1/check' --data-urlencode 'url=https://api.exa.ai/search'
```

Put your URL in place of the example and keep the single quotes. A `'` inside the URL has to be written as `%27`.

| Answer | What it means | What to do |
| --- | --- | --- |
| `ALLOW` | Content came back on a recent vet402 purchase | Pay if step 3 matches |
| `WARN` | The record has a problem, is too old, or has no purchase yet | Hold the payment, show `reason_codes` to the person who owns the wallet |
| `BLOCK` | The record says do not pay | Do not pay |
| NO RECORD (`recommendation` is `null`) | vet402 cannot say. This is neither good nor bad | Pay only if the owner accepts unknown sellers, within the limit they set. Otherwise ask, or pick a seller with a record |
| NOT CHECKED (a status other than 200, or no answer) | You learned nothing about the seller | Do not pay on it |

## 3. Compare the two

`verified_terms` in the answer holds the recipient, asset, network, scheme and amount of the last vet402 purchase that brought content back. Compare them with the entry of `accepts` you are about to pay. Stop if the recipient, asset, network or scheme differs. A lower price is fine. A higher one is a question for the owner of the wallet.

[POST /api/v1/check/presign](https://vet402.com/docs/api.md) does this comparison for you, and [this script](./stop-agent-paying-broken-x402.md) uses it.

## Checks that need no vet402

- Open the seller's own site and docs over a route you already trust. See whether they publish the same API host.
- If you paid this URL before, compare `payTo` with the address you paid then.
- Look up `payTo` in a block explorer. Many payers over many weeks is a good sign. It does not show what they received.
- Make the first payment a small one, and read the answer before the second.

## What vet402 has not checked

- Whether the answer to your request will be correct. vet402 records that a non-empty answer came back and, where the seller declares an output format, compares the two.
- Who runs the API. An `ALLOW` is about past purchases. It says nothing about the company behind them.
- Your inputs. vet402 may have sent different ones.

I run vet402, so weigh step 2 with that in mind. The rest works without it.

## Measured

On 2026-12-28 at 20:12 UTC the lookup above answered `ALLOW`. The latest delivery was on the same day, for 0.007 USDC on Base.

A past delivery is a useful hint. From 2026-10-29 to 2026-12-28, content came back on 1,604 of 1,695 payments (94.6%) where the previous vet402 payment to the same URL had brought content back. With no earlier vet402 payment for the same URL, method and chain it was 4,421 of 5,576 (79.3%). vet402 chooses which sellers to pay, so this is not a random sample. The current figures are on the [track record](https://vet402.com/track-record).

Related: [seller reputation](./x402-seller-reputation.md), [paid but no response](./x402-paid-no-response.md)
