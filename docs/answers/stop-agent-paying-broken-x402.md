# How do I stop my AI agent from paying broken or fake x402 endpoints?

Put a gate in the code that signs, outside the prompt, and let it refuse unless the seller has a recent delivery on record, the terms match and the price is under your cap. A seller's text can talk an agent out of an instruction. It cannot talk a signer out of a check in code.

## The gate

Save as `gate.py`. It uses the Python standard library, needs no key, signs nothing and pays nothing. It handles USDC on Base and refuses the rest.

```python
import base64, json, os, re, sys, threading, urllib.error, urllib.request
from decimal import Decimal

url, method, cap_usd = sys.argv[1], sys.argv[2], sys.argv[3]
request_body = json.loads(sys.argv[4]) if len(sys.argv) > 4 else {}
BASE, USDC = "eip155:8453", "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913"

def stop(why):
    sys.exit("STOP " + why)

def too_slow():
    print("STOP not finished after 60 seconds", file=sys.stderr, flush=True)
    os._exit(1)

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):  # a redirect can point inside your own network
        return None

urllib.request.install_opener(urllib.request.build_opener(NoRedirect))
timer = threading.Timer(60, too_slow)
timer.daemon = True
timer.start()

def send(to, verb, body=None):
    data = None if body is None else json.dumps(body).encode()
    headers = {"content-type": "application/json", "user-agent": "x402-gate"}
    try:
        try:
            r = urllib.request.urlopen(urllib.request.Request(to, data, headers, method=verb), timeout=20)
        except urllib.error.HTTPError as e:
            r = e
        return r.status, r.headers, r.read(10_000_000)
    except Exception:
        stop("no answer from " + to)

if not re.fullmatch("[0-9]{1,9}([.][0-9]{1,18})?", cap_usd):
    stop("the cap is not a number")
if not url.startswith("https://"):
    stop("the address is not https")
code, headers, body = send(url, method, request_body if method != "GET" else None)
if 300 <= code < 400:
    stop("the seller redirected to another address")
if code != 402:
    stop(f"the seller answered {code}, so there are no terms to check")
challenge = headers.get("payment-required") or base64.b64encode(body).decode()

code, _, body = send("https://vet402.com/api/v1/check/presign", "POST",
                        {"url": url, "method": method, "challenge": challenge})
if code != 200:
    stop(f"NOT CHECKED, vet402 answered {code}")
answer = json.loads(body)
if answer["recommendation"] != "ALLOW":
    stop(f"vet402 says {answer['recommendation'] or 'NO RECORD'} {answer['reason_codes']}")

for offer in answer["accepts"]:
    if (offer["terms_match"] is True and offer["scheme"] == "exact" and offer["network"] == BASE
            and offer["asset"].lower() == USDC and re.fullmatch("[1-9][0-9]{0,23}", str(offer["amount"]))
            and int(offer["amount"]) <= Decimal(cap_usd) * 10**6):
        print(f"PASS accepts[{offer['index']}] {offer['amount']} units of {offer['asset']} on {offer['network']} to {offer['pay_to']}")
        break
else:
    stop("no offer matches the record within the cap")
```

The arguments are the URL, the method, the most you would pay in USD, and the JSON body if there is one:

```bash
python3 gate.py https://api.exa.ai/search POST 0.01 '{"query":"x402"}'
```

Exit code 0 means PASS. Pass the body you will send, because the price can depend on it. The gate reads its own 402. In the code that signs, refuse unless scheme, network, asset and `payTo` equal the PASS line and the amount is no higher.

## What gets refused, and why

| Situation | The gate says |
| --- | --- |
| The page is down, or is no x402 API at all | `STOP the seller answered 200` or another status |
| A copy of a known API at another address | `STOP vet402 says NO RECORD` |
| The known URL with a new recipient | `STOP no offer matches the record within the cap` |
| A price over your limit | The same |
| A seller with a bad or old record, or one vet402 shows no purchase from | `STOP vet402 says BLOCK` or `WARN`, with the reasons |
| vet402 is down, or you are over its limit per minute | `STOP`, with NOT CHECKED or no answer |

`ALLOW` alone passes. You can let a person approve a `WARN` or a NO RECORD. Leave `BLOCK` and NOT CHECKED as a stop.

New honest sellers are refused too, because nobody has a record of them yet. To try one, approve it by hand with a small cap.

## Rules that need no outside service

- Give the agent its own wallet and fund it with what you can afford to lose.
- Set a limit per payment and one per day. Many small payments pass a per-payment limit.
- Keep a list of sellers you have used, with the `payTo` of each.
- Block a second signature for the same job until the first is settled or expired. [How to tell](./x402-timeout-safe-retry.md)
- Read the answer before you count the job as done, and [log it](./monitor-x402-delivery.md).

## What vet402 has not checked

- The next answer. A PASS rests on earlier purchases, and a seller can break an hour later.
- Whether the content is true or safe for your agent to read. Treat it as untrusted input.
- Your code. The gate protects the paths that go through it.

I run vet402, and the gate depends on it for the record. The rules above do not.

## Measured

On 2026-12-28 I ran the command above and got `PASS`. With a cap of 0.001 it stopped on the cap, and the same 402 under an address vet402 does not list got `NO RECORD`. Once the last delivery is over 30 days old, the same command stops on `WARN`.

A bad record is worth acting on. In the 60 days to that date vet402 sent another payment 520 times where its previous payment to the URL had brought nothing back, and content returned on 104 of them (20.0%). Some of those failures came from vet402's own requests. Details: [track record](https://vet402.com/track-record).

Related: [agent payment safety](https://vet402.com/x402/agent-payment-safety), [the MCP version](./mcp-server-verify-x402-sellers.md)
