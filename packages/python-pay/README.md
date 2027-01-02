# vet402-pay

Not yet published to PyPI.

Add a check before each x402 payment of your Python agent. Your wallet stays in your own `x402Client`. USDC on Base only.

```python
from eth_account import Account
from x402 import x402Client
from x402.mechanisms.evm.exact import ExactEvmScheme
from vet402_pay import Refused, x402_http_client

client = x402Client().register("eip155:8453", ExactEvmScheme(Account.from_key(key)))

async with x402_http_client(client, max_units=50_000, journal="/home/me/payments") as http:
    try:
        response = await http.get("https://api.example.com/v1/quote")
    except Refused as error:
        print(error.reason, error)
```

When the seller answers 402, vet402 is asked about that URL and its offers. On ALLOW, the cheapest offer that matches the last delivery is signed once. On any other answer, or none, nothing is signed and `Refused` is raised.

- `max_units` is the most that one call may pay. 1 USDC is `1_000_000`.
- `daily_units` is the most that one UTC day may pay, over every process on this machine that uses the same journal.
- `journal` is a folder with an absolute path. A note is written there before signing and removed after a good answer. If the answer never came, the note stays and the same request is refused with `previous_payment_unknown` until you look in the wallet and delete it.
- The same request again after a good answer pays again.
- A redirect to another URL is not paid.

vet402 gets the URL, the method and the offers. It does not get your key, headers, body or signature. Do not use it for a URL that holds a key.

`x402` itself refuses above 1 USDC until you call `set_spend_controls`. For your own `httpx.AsyncClient`, pass `transport=Vet402Transport(client, max_units=..., journal=...)` and a long timeout.

Python 3.10 or later, on Linux and macOS. Install from a checkout with `pip install -e packages/python-pay`.
