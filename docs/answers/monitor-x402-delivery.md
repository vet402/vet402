# How do I monitor x402 payments as a buyer and verify delivery?

Log two facts for each payment: whether the money moved, and whether usable content came back. Payment tools show the first, and your own client is the one place that sees the second, so record it there.

## A log you can add today

Save as `delivery_log.py`. It uses the Python standard library and sends nothing anywhere.

```python
import base64, json, time

def record(url, status, body, payment_response=None, pay_to=None, path="x402-deliveries.jsonl"):
    """Call this after each paid request. payment_response is the PAYMENT-RESPONSE header value."""
    body = body or b""
    try:
        receipt = json.loads(base64.b64decode(payment_response or ""))
    except ValueError:
        receipt = {}
    if not isinstance(receipt, dict):
        receipt = {}
    if status == 202:
        outcome = "PENDING"
    elif 200 <= status < 300 and body.strip():
        outcome = "CONTENT"
    elif receipt.get("transaction"):
        outcome = "PAID_NO_CONTENT"
    else:
        outcome = "UNKNOWN"
    row = {"at": int(time.time()), "url": url, "pay_to": pay_to, "status": status, "bytes": len(body), "outcome": outcome,
           "network": receipt.get("network"), "transaction": receipt.get("transaction")}
    with open(path, "a") as f:
        f.write(json.dumps(row) + "\n")
    return row

if __name__ == "__main__":
    header = base64.b64encode(b'{"network":"eip155:8453","transaction":"0xabc"}').decode()
    print(record("https://seller.example/a", 200, b'{"ok":true}', header)["outcome"])
    print(record("https://seller.example/a", 502, b"", header)["outcome"])
    print(record("https://seller.example/a", 504, b"")["outcome"])
```

Run `python3 delivery_log.py` and it prints `CONTENT`, `PAID_NO_CONTENT` and `UNKNOWN`. Pass a status of 0 when the request timed out, and `pay_to` from the 402 you signed.

## What to do with each outcome

| Outcome | Meaning | Action |
| --- | --- | --- |
| `CONTENT` | A 2xx with a body | Check the fields your task needs. A 200 can carry an error message |
| `PENDING` | A 202, so the work is still running | Poll the job URL in the body, then record the final result |
| `PAID_NO_CONTENT` | The seller named a transaction and sent nothing usable | Confirm the transfer, then contact the seller. Do not pay again yet |
| `UNKNOWN` | No receipt and no content | Look for the payment on the chain. [Check the signature](./x402-timeout-safe-retry.md) before you sign another |

## Confirm the transfer

A receipt is the seller's statement. To compare it with the chain, use a block explorer or this call, which needs no key:

```bash
curl -sL -X POST https://vet402.com/api/v1/after-pay \
  -H 'content-type: application/json' \
  -d '{"network":"eip155:8453","transaction":"0x97fafc5ea126080a970aeea2c4bbdf658e0d2518cca8e83c23a28e3341f4ce67"}' \
  | python3 -c 'import json, sys; s = json.load(sys.stdin)["summary"]; print(s["do"], s["money"])'
```

Store `money.moved`, `money.amount` and `money.to` beside your row. No value of `do` clears a second payment. The sample is a purchase by vet402, so it prints `find_your_hash`.

## Three alerts worth having

1. The same URL gives `PAID_NO_CONTENT` twice in a row. Stop paying it until someone looks.
2. `payTo` differs from the one in your last `CONTENT` row for that URL. Hold the payment.
3. `UNKNOWN` rows older than an hour. Each one may be money that left without a trace in your log.

## Where vet402 fits

Your log covers sellers after you have paid them. vet402 covers sellers before you do, by buying from them and publishing the result. The answers are `ALLOW`, `WARN`, `BLOCK`, NO RECORD and NOT CHECKED, and [this page](./check-x402-api-before-paying.md) says what to do on each. With a free key, [Watch](https://vet402.com/watch) emails you when a seller's recipient or delivery verdict changes.

## What vet402 has not checked

- Your deliveries. It has no view of your traffic, and `after-pay` tells you about the transfer alone.
- Uptime between its purchases. A seller can fail for an hour and recover without vet402 seeing it.
- Meaning. It compares the keys of an answer with the seller's declared format where there is one. It does not judge whether the content is right.

I run vet402. The log on this page works without it.

## Measured

In the 30 days to 2026-12-28, vet402 settled 2,369 purchases and could check the format of 1,902 answers. Of those, 1,791 matched what the seller had declared, 63 did not, and 48 stayed undecided. A payment that settles and returns a 200 can still bring the wrong thing, which is why `CONTENT` needs a second look. Source: `l1.answerCheck` in the [public state](https://vet402.com/api/v1/observatory/state).
