# My x402 settlement timed out. Is it safe to retry without paying twice?

It is safe to sign a new payment once the first signature has expired unused, and the token contract can tell you that. Until then the first one can still settle, and a second signature could make you pay twice.

## Two kinds of retry

| Retry | Can it take the money twice? |
| --- | --- |
| Send the same signed payment again | No, for the EIP-3009 payments below. The token contract accepts each nonce once. Do this when the seller's answer asks for it, and expect some sellers to refuse |
| Sign a new payment for the same job | Yes, if the first one also settles |

Many clients do the second kind without saying so. Turn off automatic retries around the paying call, or give the client a lasting record of what it signed.

## Check the first signature

This is for `exact` payments in USDC on Base that use an EIP-3009 authorization. You need three values from the payment you signed: `from`, `nonce` and `validBefore`. They are under `payload.authorization` in the base64 JSON of the `PAYMENT-SIGNATURE` header you sent.

Save as `auth_state.py`. It reads a public RPC, needs no key and does not contact vet402.

```python
import json, re, sys, urllib.request

wallet, nonce, valid_before = sys.argv[1], sys.argv[2], int(sys.argv[3])
RPC = "https://mainnet.base.org"
USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"

def rpc(method, params):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    headers = {"content-type": "application/json", "user-agent": "auth-state"}
    try:
        with urllib.request.urlopen(urllib.request.Request(RPC, body, headers), timeout=20) as r:
            result = json.load(r).get("result")
    except (OSError, ValueError):
        result = None
    if not result:
        sys.exit("UNREADABLE: the RPC gave no answer. Do not sign again on this.")
    return result

if not re.fullmatch("0x[0-9a-fA-F]{40}", wallet) or not re.fullmatch("0x[0-9a-fA-F]{64}", nonce):
    sys.exit("UNREADABLE: wallet or nonce has the wrong form.")

# The state and the clock come from the same finalized block.
block = rpc("eth_getBlockByNumber", ["finalized", False])
data = "0xe94a0102" + wallet[2:].rjust(64, "0") + nonce[2:]  # authorizationState(address,bytes32)
state = rpc("eth_call", [{"to": USDC, "data": data}, block["number"]])

if state == "0x" + "1".rjust(64, "0"):
    print("USED")
elif state != "0x" + "0" * 64:
    sys.exit("UNREADABLE: unexpected answer from the token contract.")
elif int(block["timestamp"], 16) >= valid_before:
    print("EXPIRED UNUSED")
else:
    print("STILL OPEN")
```

Try it with a payment of vet402's own:

```bash
python3 auth_state.py 0xc9c7b38c0942914fc8ea12063bc92dcd3b581670 0xd7931f0a0778be6a99b71f3c26282dcc58028f68c1bd2ab6c04ea92ccb7ac15e 1796666670
```

| It prints | What to do |
| --- | --- |
| `USED` | The money moved, or the authorization was cancelled. Do not sign again. [Find the transfer and contact the seller](./x402-paid-no-response.md) |
| `STILL OPEN` | Wait and run it again. The finalized block can be more than 30 minutes behind, so this can last past `validBefore` |
| `EXPIRED UNUSED` | This signature can no longer settle. A new one cannot double it |
| `UNREADABLE`, or a crash | Treat it as `STILL OPEN` |

Two traps. A nonce with a typing error also reads as unused, so copy it from the payment you sent. And if your client signed more than once for the job, run the check for each signature.

## Avoid the question next time

Save the signed payload before you send it, with an id for the job, and look there before you sign. `@vet402/sdk` can keep such a journal on disk. [Its documentation](https://vet402.com/docs/sdk.md) shows the options.

## What this does not cover

- Solana, where a payment expires with its blockhash and has no such nonce.
- Permit2 and Circle Gateway payments.
- Other tokens and chains. The script on [settlement_pending](https://vet402.com/errors/settlement-pending) handles several more.

vet402 has not checked your payment, and the script does not tell it anything. `POST /api/v1/after-pay` reads a transaction you name. It cannot see an unused signature, so no value of its `summary.do` means you may pay again.

## Measured

As of 2026-12-28 at 20:14 UTC, 18,776 of vet402's purchases had settled. In 1,572 of them the seller's answer carried no settlement receipt, and vet402 matched the transfer on the chain afterwards. So a missing receipt does not show that the payment failed. The count is `l1.settledLateLinked` in the [public state](https://vet402.com/api/v1/observatory/state).

I run vet402. The sample payment above settled, and the command printed `USED` on 2026-12-28.
