// /blog/how-to-check-an-x402-api-before-paying の台本 read_402.py（python3 の標準の部品だけ・鍵なし）。払わない・署名しない。
// 転送は追わない。全体で 60 秒、本文は 10 MB まで。売り手の文字は show() を通してから出す。読めない時は 0 件と言わずに止まる。
// 入口: READ_402_SCRIPT、READ_402_BLOCKS、RPC_MAX_BLOCKS。
/** 台本が数えるブロックの数。台本の中の値と同じ事は試験が見る。 */
export const READ_402_BLOCKS = 40_000;
/** 台本の使う公開の RPC が 1 回に受ける幅（超えた時の答え: exceed maximum block range: 50000）。 */
export const RPC_MAX_BLOCKS = 50_000;

export const READ_402_SCRIPT = `import base64, json, os, re, sys, threading, urllib.error, urllib.request
from decimal import Decimal

url, method = sys.argv[1], sys.argv[2]
RPC = "https://base-rpc.publicnode.com"
USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913"
TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"

def stop(why):
    sys.exit("STOP: " + why)

def too_slow():
    print("STOP: not finished after 60 seconds", file=sys.stderr, flush=True)
    os._exit(1)

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):  # a redirect can point inside your own network
        return None

urllib.request.install_opener(urllib.request.build_opener(NoRedirect))
timer = threading.Timer(60, too_slow)
timer.daemon = True
timer.start()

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
        if 300 <= r.status < 400: stop("redirected")
        return r.status, r.headers, r.read(10_000_000)
    except Exception as e:
        stop(f"no answer from {show(u)}: {show(e)}")

def rpc(name, *params):
    call = {"jsonrpc": "2.0", "id": 1, "method": name, "params": params}
    return json.loads(fetch(RPC, json.dumps(call).encode(), "POST")[2])["result"]

def price(o):
    return o.get("amount" if o["version"] == 2 else "maxAmountRequired")

def problem(o):
    if o.get("network") not in ("eip155:8453", "base"):
        return f"network {show(o.get('network'))} is not Base"
    if str(o.get("asset")).lower() != USDC:
        return f"token {show(o.get('asset'))} is not USDC on Base, whatever its name says"
    if not re.fullmatch("0x[0-9a-fA-F]{40}", str(o.get("payTo"))):
        return f"payTo {show(o.get('payTo'))} is not an address"
    if not re.fullmatch("[0-9]{1,24}", str(price(o))):
        return f"no valid price for x402 version {show(o['version'])}"

if not url.startswith("https://"): stop("plain http")
status, headers, body = fetch(url, b"{}" if method == "POST" else None, method)
if status != 402: stop(f"HTTP {status}, no payment request")
raw, offers, places = headers.get("payment-required"), [], []
try:
    for place, text in (("header", raw and base64.b64decode(raw)), ("body", body)):
        if place == "header" and not raw or place == "body" and raw and b'"accepts"' not in body: continue
        terms = json.loads(text)
        for o in terms["accepts"]:
            o = dict(o, version=terms.get("x402Version"))
            if o in offers: continue  # the body repeats this header offer
            offers.append(o)
            places.append(place)
except Exception:
    stop("HTTP 402, but its terms cannot be read")

found = {}
for n, o in enumerate(offers[:10], 1):
    why = problem(o)
    if why:
        print(f"Offer {n}: SKIPPED, {why}")
        continue
    units, extra = int(price(o)), o.get("extra")
    name = extra.get("name") if isinstance(extra, dict) else None
    print(f"Offer {n} ({places[n - 1]}, scheme {show(o.get('scheme'))}): {Decimal(units) / 10**6:f} USDC on Base "
        f"to {o['payTo']}, name {show(name)}", flush=True)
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
        same = [x["topics"][1] for x in logs if int(x["data"], 16) in prices]
        print(f"{pay_to}: {len(logs)} USDC transfers in over {(t1 - t0) / 3600:.1f} hours, "
            f"{len(same)} at a price above, from {len(set(same))} senders")
except Exception:
    stop("the Base RPC gave no usable answer, so the transfers were not counted")`;
