"""署名の確かめの台本を、同じプロセスで何度も動かす（通信は偽の RPC）。tests/x402-errors.test.ts が呼ぶ。

引数: 台本の本文のファイル、payments.json。結果は JSON 1 つで返し、判定は呼び手がする。
payments.json は記録の 189 件の形（網・鍵の並び・資産・決済の有無）。財布・nonce・期限・金額・売り手の文は置き換えてある。
"""
import base64, contextlib, copy, io, json, os, random, re, sys, urllib.request

CODE = compile(open(sys.argv[1]).read(), "check", "exec")
PAYMENTS = json.load(open(sys.argv[2]))
CHAINS = {"mainnet.base.org": 8453, "sepolia.base.org": 84532, "bsc-dataseed.bnbchain.org": 56, "arb1.arbitrum.io": 42161,
          "api.avax.network": 43114, "forno.celo.org": 42220, "rpc.mainnet.arc.io": 5042}
SPENT = set()  # (chainId, token, call data)
CALLS = [0]
LATE, EARLY = 1999999999, 1700000000  # 確定したブロックの時刻。どの支払いの期限よりも後・前
# (確定の時刻, 使用済みが確定に見えるか, 使用済みが最新に見えるか。None は最新が読めない)
MODES = {
    "agree": (LATE, True, True),
    "only latest": (EARLY, False, True),
    "only latest, late": (LATE, False, True),
    "only finalized": (EARLY, True, False),
    "only finalized, late": (LATE, True, False),
    "latest unreadable": (EARLY, True, None),
    "latest unreadable, late": (LATE, True, None),
}
MODE = ["agree"]


def fake_urlopen(request, timeout=None):
    CALLS[0] += 1
    chain, asked = CHAINS[request.host], json.loads(request.data)
    if asked["method"] == "eth_chainId":
        result = hex(chain)
    elif asked["method"] == "eth_getBlockByNumber":
        assert asked["params"] == ["finalized", False]
        result = {"number": "0x10", "timestamp": hex(MODES[MODE[0]][0])}
    else:
        call, block = asked["params"]
        assert block in ("0x10", "latest")
        shows = MODES[MODE[0]][1 if block == "0x10" else 2]
        if shows is None:
            return io.BytesIO(b'{"jsonrpc":"2.0","id":1,"error":{"code":-32000,"message":"0x%064d"}}' % 0)
        result = "0x" + ("1" if shows and (chain, call["to"].lower(), call["data"].lower()) in SPENT else "0").rjust(64, "0")
    return io.BytesIO(json.dumps({"jsonrpc": "2.0", "id": 1, "result": result}).encode())


urllib.request.urlopen = fake_urlopen


def run(value):
    os.environ["PAYMENT"] = value
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        exec(CODE, {"__name__": "check"})
    lines = out.getvalue().split("\n")
    assert len(lines) == 3 and lines[2] == "" and out.getvalue().isascii(), lines
    return lines[0], lines[1]


def b64(text):
    return base64.b64encode(text if isinstance(text, bytes) else text.encode()).decode()


def dumps(value):
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False)


def spend(payment):
    auth, terms = payment["payload"]["authorization"], payment["accepted"]
    data = "0xe94a0102" + auth["from"][2:].rjust(64, "0") + auth["nonce"][2:]
    SPENT.add((int(terms["network"].split(":")[1]), terms["asset"].lower(), data.lower()))


def is_gateway(payment):
    return "GatewayWallet" in dumps(payment)


def says_unused(payment, answer):
    """この支払いについて「使われていない」と言ったか。別の nonce・from の答えは、その値が行に出る。"""
    auth = payment["payload"]["authorization"]
    return answer.startswith("EXPIRED UNUSED") and auth["nonce"].lower() in answer.lower() and auth["from"].lower() in answer.lower()


random.seed(20261228)
report = {}
settled = [p for _, done, p in PAYMENTS if done and "accepted" in p]
for p in settled:
    if not is_gateway(p):  # Gateway の記録はトークンに無いので、チェーンは常に 0 を返す
        spend(p)

# 1. 記録の形のまま（どの RPC でも）
report["records"] = {}
for MODE[0] in MODES:
    kinds = report["records"][MODE[0]] = {}
    for network, done, p in PAYMENTS:
        answer = run(b64(dumps(p)))[1].split(":")[0]
        key = "%s %s" % ("settled" if done else "open", "covered" if "accepted" in p and not is_gateway(p) else "not covered")
        kinds.setdefault(key, {}).setdefault(answer, 0)
        kinds[key][answer] += 1
MODE[0] = "agree"

# 2. 切断: 説明文 5 種 × 普通と Gateway × 全部の位置（base64 の字と、JSON の字）
CUT = "UNREADABLE: the pasted value is cut"
cuts = {"tried": 0, "answers": {}, "whole": {}}
plain = next(p for p in settled if p["accepted"]["network"] == "eip155:8453")
gateway = next(p for p in settled if is_gateway(p))


def cut_answer(value):
    first, answer = run(value)
    cuts["tried"] += 1
    key = CUT if answer.startswith(CUT) and "nonce NOT READ" in first else answer
    cuts["answers"][key] = cuts["answers"].get(key, 0) + 1


for kind, p in (("plain", plain), ("gateway", gateway)):
    for words in ("}", "}}", "}}}", '\\"}}', "use {id"):
        changed = {"x402Version": 2, "payload": p["payload"], "resource": {"url": "https://seller.example", "description": words}, "accepted": p["accepted"]}
        text = dumps(changed)
        value = b64(text)
        cuts["whole"].setdefault(kind, []).append(run(value)[1].split(":")[0])
        for i in range(len(value)):
            cut_answer(value[:i])
        for i in range(len(text)):
            cut_answer(b64(text[:i]))
for MODE[0] in MODES:
    for p in settled:
        value = b64(dumps(p))
        for i in random.sample(range(len(value)), 40):
            cut_answer(value[:i])
MODE[0] = "agree"
report["cuts"] = cuts

# 3. 書き換え: 決済済みの支払いを、乱数で壊す（字の置き換え・削除・挿入・重複・入れ替え、JSON の字と base64 の字）
ALPHABET = '{}[]":,\\ 0123456789abcdefxABCDEFX\u00a0\u001b\n'
rewrites = {}


def damage(text, letters):
    for _ in range(random.choice((1, 1, 1, 2, 3, 6))):
        i, j = random.randrange(len(text)), random.randrange(len(text))
        kind = random.randrange(5)
        if kind == 0:
            text = text[:i] + random.choice(letters) + text[i + 1:]
        elif kind == 1:
            text = text[:i] + text[i + random.randrange(1, 40):]
        elif kind == 2:
            text = text[:i] + random.choice(letters) + text[i:]
        elif kind == 3:
            text = text[:i] + text[i:i + 40] + text[i:]
        else:
            text = text[:min(i, j)] + text[max(i, j):] + text[min(i, j):max(i, j)]
        text = text or "x"
    return text


BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/="
for MODE[0] in MODES:
    seen_mode = rewrites[MODE[0]] = {"tried": 0, "unused": [], "starts": {}}
    for p in settled:
        text, value = dumps(p), b64(dumps(p))
        for n in range(300):
            broken = b64(damage(text, ALPHABET)) if n % 2 else damage(value, BASE64)
            answer = run(broken)[1]
            seen_mode["tried"] += 1
            start = answer.split(":")[0]
            seen_mode["starts"][start] = seen_mode["starts"].get(start, 0) + 1
            if says_unused(p, answer):
                seen_mode["unused"].append([broken, answer])
    seen_mode["unused"] = seen_mode["unused"][:3]
MODE[0] = "agree"
report["rewrites"] = rewrites

# 4. 欄の消去・移動・重複（構造の書き換え）
moved = []
for p in settled:
    for box in ("accepted", "payload"):
        for source in (p[box], p[box].get("authorization", {}), p[box].get("extra", {})):
            for key in list(source):
                q = copy.deepcopy(p)
                target = q[box] if source is p[box] else q[box]["authorization"] if source is p[box].get("authorization") else q[box]["extra"]
                gone = target.pop(key)
                moved.append((p, q))
                r = copy.deepcopy(q)
                r[key] = gone
                r["resource"][key] = gone
                moved.append((p, r))
    # 同じ鍵を 2 回書いた JSON（読む側によって値が変わる）
    text = dumps(p)
    moved.append((p, text.replace('"accepted":{', '"accepted":{"extra":{},', 1)))
    moved.append((p, text.replace('"accepted":{', '"accepted":{"asset":"%s","extra":{"name":"USD Coin"}},"accepted":{' % p["accepted"]["asset"], 1)))
    moved.append((p, text[:-1] + ',"accepted":{"scheme":"exact","network":"%s","asset":"%s"}}' % (p["accepted"]["network"], p["accepted"]["asset"])))
structure = {"tried": 0, "unused": []}
for MODE[0] in MODES:
    for p, q in moved:
        answer = run(b64(q if isinstance(q, str) else dumps(q)))[1]
        structure["tried"] += 1
        if says_unused(p, answer):
            structure["unused"].append([MODE[0], dumps(q)[:400], answer])
MODE[0] = "agree"
structure["unused"] = structure["unused"][:3]
report["structure"] = structure

# 5. 1 か所の打ち違え 43 通り
base = {"x402Version": 2, "accepted": {"scheme": "exact", "network": "eip155:8453", "asset": plain["accepted"]["asset"], "amount": "1000", "extra": {"name": "USD Coin", "version": "2"}},
        "payload": {"signature": "0x", "authorization": dict(plain["payload"]["authorization"], validBefore="1796666670")}}
F, U, N = base["payload"]["authorization"]["from"], base["accepted"]["asset"], base["payload"]["authorization"]["nonce"]
other = lambda c: "1" if c != "1" else "2"
TYPOS = {
    "from": {"no 0x": F[2:], "39": F[:-1], "41": F + "0", "0X": "0X" + F[2:], "upper": "0x" + F[2:].upper(), "other": "0x" + "4" * 40, "1 digit": F[:-1] + other(F[-1]), "missing": None, "space": " " + F, "ens": "name.eth"},
    "nonce": {"no 0x": N[2:], "63": N[:-1], "65": N + "0", "1 digit": N[:-1] + other(N[-1]), "decimal": str(int(N, 16)), "non-hex": N[:-1] + "g", "upper": "0x" + N[2:].upper(), "missing": None},
    "validBefore": {"past": "1696666670", "future": "1999999999", "ms": "1796666670000", "9 digits": "179666667", "number": 1796666670, "leading 0": "0796666670", "hex": "0x6b16a1ae", "missing": None},
    "asset": {"weth": "0x4200000000000000000000000000000000000006", "wallet": F, "no 0x": U[2:], "sepolia usdc": "0x036CbD53842c5426634e7929541eC2318f3dCF7e", "1 digit": U[:-1] + "4", "eurc": "0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42", "symbol": "USDC"},
    "network": {"base sepolia": "eip155:84532", "bnb": "eip155:56", "arbitrum": "eip155:42161", "name": "base", "1": "eip155:1", "137": "eip155:137", "number": "8453", "space": "eip155:8453 ", "caps": "EIP155:8453", "solana": "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"},
}
report["control"] = run(b64(dumps(base)))[1].split(":")[0]
report["typos"] = {}
for field, values in TYPOS.items():
    for name, value in values.items():
        q = copy.deepcopy(base)
        box = q["accepted"] if field in ("asset", "network") else q["payload"]["authorization"]
        if value is None:
            box.pop(field)
        else:
            box[field] = value
        report["typos"]["%s %s" % (field, name)] = run(b64(dumps(q)))[1].split(":")[0]
print(json.dumps(report))
