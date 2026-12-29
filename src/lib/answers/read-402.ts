// /blog/how-to-check-an-x402-api-before-paying の台本 read_402.py（python3 の標準の部品だけ・鍵なし）。払わない・署名しない。
// 売り手の文字は show() を通してから出す（端末の制御文字を逃がし、60 字で切る）。読めない時は 0 件と言わずに止まる。
// 入口: READ_402_SCRIPT。
export const READ_402_SCRIPT = `import base64, json, re, sys, urllib.error, urllib.request
from decimal import Decimal

url, method = sys.argv[1], sys.argv[2]
RPC = "https://base-rpc.publicnode.com"
USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913"
TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"

def stop(why):
    sys.exit("STOP: " + why)

def show(x):  # the seller typed it, so escape it and cut it
    return ascii(str(x)[:60])

def fetch(u, body, m):
    req = urllib.request.Request(u, data=body, method=m,
        headers={"content-type": "application/json", "user-agent": "read-402"})
    try:
        try:
            r = urllib.request.urlopen(req, timeout=20)
        except urllib.error.HTTPError as e:
            r = e
        if r.geturl() != u: stop("redirected")
        return r.status, r.headers, r.read(10_000_000)
    except Exception as e:
        stop(f"no answer from {show(u)}: {show(e)}")

def rpc(name, *params):
    call = {"jsonrpc": "2.0", "id": 1, "method": name, "params": params}
    return json.loads(fetch(RPC, json.dumps(call).encode(), "POST")[2])["result"]

def problem(o):
    if o.get("network") not in ("eip155:8453", "base"):
        return f"network {show(o.get('network'))} is not Base"
    if str(o.get("asset")).lower() != USDC:
        return f"token {show(o.get('asset'))} is not USDC on Base, whatever its name says"
    if not re.fullmatch("0x[0-9a-fA-F]{40}", str(o.get("payTo"))):
        return f"payTo {show(o.get('payTo'))} is not an address"
    if not re.fullmatch("[0-9]{1,24}", str(o.get("amount", o.get("maxAmountRequired")))):
        return "the amount is not a whole number of token units"

if not url.startswith("https://"): stop("plain http")
status, headers, body = fetch(url, b"{}" if method == "POST" else None, method)
if status != 402: stop(f"HTTP {status}, no payment request")
raw = headers.get("payment-required")
try:
    offers = [dict(o) for o in json.loads(base64.b64decode(raw) if raw else body)["accepts"]]
except Exception:
    stop("HTTP 402, but its terms cannot be read")

found = {}
for n, o in enumerate(offers[:10], 1):
    why = problem(o)
    if why:
        print(f"Offer {n}: SKIPPED, {why}")
        continue
    units, extra = int(o.get("amount", o.get("maxAmountRequired"))), o.get("extra")
    name = extra.get("name") if isinstance(extra, dict) else None
    print(f"Offer {n}: {Decimal(units) / 10**6:f} USDC on Base to {o['payTo']}, name {show(name)}")
    found.setdefault(o["payTo"].lower(), set()).add(units)
if len(offers) > 10: print(f"{len(offers) - 10} more offers not shown")
if not found: stop("no offer in USDC on Base")

try:
    last = int(rpc("eth_blockNumber"), 16) - 10
    first = last - 40_000
    t0, t1 = (int(rpc("eth_getBlockByNumber", hex(b), False)["timestamp"], 16) for b in (first, last))
    for pay_to, prices in found.items():
        logs = rpc("eth_getLogs", {"address": USDC, "fromBlock": hex(first), "toBlock": hex(last),
            "topics": [TRANSFER, None, "0x" + pay_to[2:].rjust(64, "0")]})
        same = sum(int(x["data"], 16) in prices for x in logs)
        senders = len({x["topics"][1] for x in logs})
        print(f"{pay_to}: {len(logs)} USDC transfers in over {(t1 - t0) / 3600:.1f} hours, "
            f"{same} at a price above, {senders} senders")
except Exception:
    stop("the Base RPC gave no usable answer, so the transfers were not counted")`;
