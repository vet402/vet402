// ============================================================
// 失敗の辞典（/errors）の「金は動いたか」を確かめるコマンド。保存しても貼っても、1 つだけで動く形で置く。
// 入口: AUTHORIZATION_CHECK、SDK_PAYMENT_LINE、AFTER_PAY_CHECK、READ_402、READ_402_BODY、BALANCE_CHECK。
//
// 例の値は vet402 自身が 2026-12-07 に払い、公開の台帳に載っている Base の支払い（伏せる決まりの購入ではない）。
// JSON は python3 の標準の部品（base64 と json）で丸ごと読む。shell は値を渡すだけで、中を読まない。
// python3 が無い時は「確かめていない」と出す。別の言語の同じ台本は置かない（13 頁が長くなり、判定が 2 つになる）。
//
// AUTHORIZATION_CHECK の決まり:
//   - 網・トークンは accepted、from・nonce・期限は payload.authorization の決まった場所だけから取る。
//     同じ名前で違う値が別の場所にある支払いと、鍵が重複した JSON は断る。
//   - finalized の 1 つのブロックで時刻と authorizationState を読む。「使われていない」と「期限を過ぎた」が
//     同じブロックでそろい、最新の状態も「使われていない」と読めた時だけ、もう決済されないと言う。
//     どちらかで使用済みなら USED、どちらかが読めなければ UNREADABLE（確定は 30 分ほど遅れることがある）。
//   - 読むのは表の網とトークンだけ。RPC の chainId が支払いの網と違えば答えない。
//   - 署名の記録がトークンに無い支払い（Circle Gateway。verifyingContract がトークンと違う）は対象外。
//     署名の相手を示す extra.name が、そのトークンの名前と一致した時だけ答える（SDK はトークンのドメインでだけ署名する）。
//   - 見本には sample の印を付ける。見本の一部だけを書き換えた時は、USED 以外の答えを出さない。
//   - 支払いには売り手の書いた値が入るので、決まった形の値だけを画面に出す。
// コードの中に # の行と [!…] を置かない（対話の zsh は # をコメントと読まず、対話の bash と zsh は ! を履歴に展開する）。
// 動作は tests/x402-errors.test.ts（偽の RPC）と tests/fixtures/x402-errors/（切断・書き換え・記録の形）が確かめる。
// ============================================================

/** 見本の支払い（base64。送るヘッダと同じ形に、sample の印を付けた物。署名は入っていない）。 */
export const SAMPLE_PAYMENT = "eyJzYW1wbGUiOiJ5ZXMiLCJ4NDAyVmVyc2lvbiI6MiwiYWNjZXB0ZWQiOnsic2NoZW1lIjoiZXhhY3QiLCJuZXR3b3JrIjoiZWlwMTU1Ojg0NTMiLCJhc3NldCI6IjB4ODMzNTg5ZkNENmVEYjZFMDhmNGM3QzMyRDRmNzFiNTRiZEEwMjkxMyIsImV4dHJhIjp7Im5hbWUiOiJVU0QgQ29pbiIsInZlcnNpb24iOiIyIn19LCJwYXlsb2FkIjp7ImF1dGhvcml6YXRpb24iOnsiZnJvbSI6IjB4YzljN2IzOGMwOTQyOTE0ZmM4ZWExMjA2M2JjOTJkY2QzYjU4MTY3MCIsIm5vbmNlIjoiMHhkNzkzMWYwYTA3NzhiZTZhOTliNzFmM2MyNjI4MmRjYzU4MDI4ZjY4YzFiZDJhYjZjMDRlYTkyY2NiN2FjMTVlIiwidmFsaWRCZWZvcmUiOiIxNzk2NjY2NjcwIn19fQ==";

function sampleAuthorizationFromPayment(): { payer: string; nonce: string; validBefore: string } {
  const sent = JSON.parse(Buffer.from(SAMPLE_PAYMENT, "base64").toString()) as {
    payload: { authorization: { from: string; nonce: string; validBefore: string } };
  };
  const authorization = sent.payload.authorization;
  return { payer: authorization.from, nonce: authorization.nonce, validBefore: authorization.validBefore };
}

const SAMPLE_AUTH = sampleAuthorizationFromPayment();
/** Payer from SAMPLE_PAYMENT (spent authorization on Base USDC, live RPC reads used). */
export const SAMPLE_PAYER = SAMPLE_AUTH.payer;
/** Nonce from SAMPLE_PAYMENT (spent on Base USDC, live RPC reads used). */
export const SAMPLE_NONCE = SAMPLE_AUTH.nonce;
/** Payer from SAMPLE_PAYMENT with an unset nonce (live RPC reads unused on a finalized block). */
export const SAMPLE_UNUSED_NONCE = "0x000000000000000000000000000000000000000000000000000000000000dead";
export const SAMPLE_VALID_BEFORE = SAMPLE_AUTH.validBefore;
export const SAMPLE_TX = "0xa5eb5e968c7725dd01b48c55a6c5e6f2359062bb3c69bae95a62a26e2d0877a3";

const USDC_BASE_MAINNET = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

export function authorizationStateCalldata(payer: string, nonce: string): string {
  return `0xe94a0102${payer.slice(2).padStart(64, "0")}${nonce.slice(2)}`;
}

const HEX40 = /^0x[0-9a-fA-F]{40}$/;
const HEX64 = /^0x[0-9a-fA-F]{64}$/;

/** Same data field the head shell builds when PAYER and NONCE pass its length and hex checks. */
export function authorizationStateHeadData(payer: string, nonce: string): string | null {
  if (!HEX40.test(payer) || !HEX64.test(nonce)) return null;
  return authorizationStateCalldata(payer, nonce);
}

function authorizationStateHeadShell(payerLine: string, nonceLine: string): string {
  const usdc = USDC_BASE_MAINNET;
  return `${payerLine}
${nonceLine}
ph=\${PAYER#0x}; nh=\${NONCE#0x}
if [ \${#ph} -ne 40 ] || [ \${#nh} -ne 64 ]; then
  echo Stop: PAYER is 0x plus 40 hex digits. NONCE is 0x plus 64 hex digits.
  exit 0
fi
hex=\$(printf %s%s "\$ph" "\$nh" | tr -cd 0-9a-fA-F)
if [ \${#hex} -ne 104 ]; then
  echo Stop: PAYER and NONCE must be hexadecimal.
  exit 0
fi
D=0xe94a0102\$(printf %064s "\$ph" | tr ' ' 0)\${nh}
curl -sS -X POST https://mainnet.base.org -H 'content-type: application/json' -d "{\\"jsonrpc\\":\\"2.0\\",\\"id\\":1,\\"method\\":\\"eth_call\\",\\"params\\":[{\\"to\\":\\"${usdc}\\",\\"data\\":\\"\$D\\"},\\"finalized\\"]}"`;
}

/** Set PAYER and NONCE from your payment, then run. Builds eth_call data in the shell. */
export const AUTHORIZATION_STATE_HEAD_CURL = authorizationStateHeadShell("PAYER=0x…", "NONCE=0x…");

/** Sample payer and spent nonce (live Base RPC returns a result ending in 1 on a finalized block). */
export const AUTHORIZATION_STATE_HEAD_SAMPLE_SPENT = authorizationStateHeadShell(`PAYER=${SAMPLE_PAYER}`, `NONCE=${SAMPLE_NONCE}`);

/** Sample payer with an unset nonce (live Base RPC returns a result ending in 0 on a finalized block). */
export const AUTHORIZATION_STATE_HEAD_CURL_UNUSED = authorizationStateHeadShell(`PAYER=${SAMPLE_PAYER}`, `NONCE=${SAMPLE_UNUSED_NONCE}`);

export const AUTHORIZATION_STATE_HEAD_NOTE =
  "On Base USDC, selector 0xe94a0102 reads authorizationState at a finalized block. A result ending in 1 means used or canceled. A result ending in 0 is not enough alone. Use Full check with your payer, nonce, and validBefore before you sign again.";

export const AUTHORIZATION_STATE_UNUSED_LEAD =
  "The script below sets sample payer and nonce values only. On a finalized block the unset sample nonce returns a result ending in 0. Use it to see the shape of an open slot, not to judge your own payment.";

export const AUTHORIZATION_STATE_HEAD_LIVE =
  "Sample values only: the spent sample nonce in SAMPLE_PAYMENT returns a result ending in 1 on a finalized block on 2026-12-30. The unset sample nonce below returns a result ending in 0.";

// 貼る値は、引用符つきの終わりの印を持つヒアドキュメントで受ける。中の文字を shell は読まない。
// macOS の bash と sh（3.2）は貼り付けの始まりと終わりの印を持たず、対話の端末では複数行の貼り付けの行が混ざる。
// 値を使わず、最初に UNREADABLE と、保存して動かす方法を出す。印を扱う zsh と bash 5 はそのまま進む。
const PASTE_GUARD = `case "$-:$BASH_VERSION" in *i*:[1-4].*) PASTE=mixed; echo "UNREADABLE: this shell can mix the lines of a paste. Save the whole block with a text editor as check.sh, then run: sh check.sh" ;; *) PASTE=whole ;; esac
`;
/** 台本を python3 へ渡す。-I は、いる場所のファイルと環境の設定を読み込まない。 */
const python = (env: string, code: string) => `${env} python3 -I - <<'END_OF_CHECK' || echo "UNREADABLE: python3 did not finish, so nothing was checked. Do not sign on this result. Install python3, or run this on a machine that has it."
${code}
END_OF_CHECK`;

export const AUTHORIZATION_CHECK = `${PASTE_GUARD}IFS= read -r PAYMENT <<'END_OF_PAYMENT'
${SAMPLE_PAYMENT}
END_OF_PAYMENT
if [ "$PASTE" = whole ]; then
${python('PAYMENT="$PAYMENT"', `import base64, json, os, re, urllib.request

NETWORKS = {
    "eip155:8453": ("https://mainnet.base.org", "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", "USD Coin"),
    "eip155:84532": ("https://sepolia.base.org", "0x036CbD53842c5426634e7929541eC2318f3dCF7e", "USDC"),
    "eip155:56": ("https://bsc-dataseed.bnbchain.org", "0x8d0D000Ee44948FC98c9B98A4FA4921476f08B0d", "World Liberty Financial USD"),
    "eip155:42161": ("https://arb1.arbitrum.io/rpc", "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", "USD Coin"),
    "eip155:43114": ("https://api.avax.network/ext/bc/C/rpc", "0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E", "USD Coin"),
    "eip155:42220": ("https://forno.celo.org", "0xcebA9300f2b948710d2653dD7B07f33A8B32118C", "USDC"),
    "eip155:5042": ("https://rpc.mainnet.arc.io", "0x3600000000000000000000000000000000000000", "USDC"),
}
seen = []

def pairs(items):
    seen.extend(items)
    if len(dict(items)) < len(items):
        raise ValueError("a key appears twice")
    return dict(items)

def pick(box, name, shape):
    value = box.get(name) if isinstance(box, dict) else None
    others = [v for k, v in seen if k == name and (name != "asset" or str(v).startswith("0x"))]
    good = isinstance(value, str) and re.fullmatch(shape, value) and all(v == value for v in others)
    return value if good else None

def rpc(url, method, *params):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    request = urllib.request.Request(url, body, {"content-type": "application/json", "user-agent": "x402-check"})
    return json.loads(urllib.request.urlopen(request, timeout=20).read())["result"]

def read_chain(network, token, payer, nonce):
    url = NETWORKS[network][0]
    if "eip155:%d" % int(rpc(url, "eth_chainId"), 16) != network:
        raise ValueError("another chain")
    call = {"to": token, "data": "0xe94a0102" + payer[2:].rjust(64, "0") + nonce[2:]}

    def used(at):
        state = rpc(url, "eth_call", call, at)
        if re.fullmatch("0x0{63}[01]", state) is None:
            raise ValueError("no state")
        return state.endswith("1")

    block = rpc(url, "eth_getBlockByNumber", "finalized", False)
    states = [used(block["number"]), used("latest")]
    return any(states), int(block["timestamp"], 16)

def answer():
    try:
        sent = json.loads(base64.b64decode(os.environ["PAYMENT"].strip(), validate=True), object_pairs_hook=pairs)
    except Exception:
        sent = None
    whole = isinstance(sent, dict)
    terms, payload = (sent.get("accepted"), sent.get("payload")) if whole else (None, None)
    signed = payload.get("authorization") if isinstance(payload, dict) else None
    network = pick(terms, "network", "[0-9A-Za-z:]{1,80}")
    token = pick(terms, "asset", "0x[0-9a-fA-F]{40}")
    payer = pick(signed, "from", "0x[0-9a-fA-F]{40}")
    nonce = pick(signed, "nonce", "0x[0-9a-fA-F]{64}")
    until = pick(signed, "validBefore", "[0-9]{10}")
    domain = terms.get("extra") if isinstance(terms, dict) else None
    name = domain.get("name") if isinstance(domain, dict) else None
    _, usd, usd_name = NETWORKS.get(network, ("", "", ""))
    by_sdk = whole and sent.get("signer") == "@vet402/sdk"
    sample = whole and "sample" in sent
    print("%s: network %s, token %s, from %s, nonce %s, validBefore %s" % (
        "SAMPLE by vet402, this is not your payment" if sample else "Payment checked",
        *(v or "NOT READ" for v in (network, token, payer, nonce, until))))
    if whole is False:
        return "UNREADABLE: the pasted value is cut, or is not one payment header in base64 on one line. Do not sign on this result. Copy the whole value and run this again."
    ledgers = [str(v).lower() for k, v in seen if k == "verifyingContract"]
    if (None in (network, token, payer, nonce, until) or terms.get("scheme") != "exact"
            or token.lower() != usd.lower() or (name != usd_name and by_sdk is False)
            or any(v != token.lower() for v in ledgers) or "GatewayWallet" in str(sent)):
        return "UNREADABLE: this check does not cover this payment, or a field in it has another shape. Do not sign on this result. Read the text below this command."
    try:
        used, now = read_chain(network, token, payer, nonce)
    except Exception:
        return "UNREADABLE: the chain gave no answer about this payment. Do not sign on this result. Run it again, and if it repeats read the text below this command."
    if used:
        return "USED: this authorization is spent. Do not pay again. Look for the transfer in the token transfers of %s on %s." % (payer, network)
    if sample:
        return "UNREADABLE: the sample was edited. Replace all of it with your payment."
    if now >= int(until):
        return "EXPIRED UNUSED: nonce %s from %s was not used and can no longer settle on %s." % (nonce, payer, network)
    return "STILL OPEN: this authorization is not used, and counted from the last finalized block it can settle for %d more seconds. Wait, then run this again." % (int(until) - now)

print(answer())`)}
fi`;

/** 結果の receipt から、確かめに貼る値を作る（@vet402/sdk）。署名は入らない。signer は、SDK がトークンのドメインで署名した印。 */
export const SDK_PAYMENT_LINE = `const { network, asset, retry } = result.receipt;
const payment = { signer: "@vet402/sdk", x402Version: 2, accepted: { scheme: "exact", network, asset }, payload: { authorization: retry.authorization } };
process.stdout.write(Buffer.from(JSON.stringify(payment)).toString("base64") + "\\n");`;

// 売り手の PAYMENT-RESPONSE は丸ごと貼らせ、手で復号させない。画面に出すのは決まった形の値だけ。
export const AFTER_PAY_CHECK = `${PASTE_GUARD}IFS= read -r RESPONSE <<'END_OF_RESPONSE'

END_OF_RESPONSE
IFS= read -r NETWORK <<'END_OF_NETWORK'
eip155:8453
END_OF_NETWORK
IFS= read -r TX <<'END_OF_TX'
${SAMPLE_TX}
END_OF_TX
if [ "$PASTE" = whole ]; then
${python('RESPONSE="$RESPONSE" NETWORK="$NETWORK" TX="$TX"', `import base64, json, os, re, urllib.error, urllib.request

def shown(value):
    good = isinstance(value, str) and re.fullmatch("[0-9A-Za-z:._@-]{1,120}", value)
    return value if good else "NOT READ"

def after_pay(network, tx):
    body = json.dumps({"network": network, "transaction": tx}).encode()
    headers = {"content-type": "application/json", "user-agent": "x402-check"}
    try:
        reply = urllib.request.urlopen(urllib.request.Request("https://vet402.com/api/v1/after-pay", body, headers), timeout=60)
    except urllib.error.HTTPError as error:
        reply = error
    except Exception:
        return None, {}
    try:
        data = json.loads(reply.read())
    except Exception:
        data = None
    return str(reply.code), data if isinstance(data, dict) else {}

def answer():
    network, tx, reason = os.environ["NETWORK"], os.environ["TX"], None
    pasted = os.environ["RESPONSE"].strip()
    if pasted:
        try:
            sent = json.loads(base64.b64decode(pasted, validate=True))
            network, tx, reason = sent.get("network"), sent.get("transaction"), sent.get("errorReason")
        except Exception:
            return "UNREADABLE: the pasted value is cut, or is not one PAYMENT-RESPONSE header in base64 on one line. Copy the whole value and run this again."
    whose = "SAMPLE by vet402, this is not your payment" if tx == "${SAMPLE_TX}" else "Transaction checked"
    print("%s: transaction %s, network %s" % (whose, shown(tx), shown(network)))
    if reason:
        print("errorReason in PAYMENT-RESPONSE: " + shown(reason))
    if "NOT READ" in (shown(tx), shown(network)):
        return "UNREADABLE: there is no transaction to look up. Run the authorization check."
    code, data = after_pay(network, tx)
    payment = data.get("payment")
    if code == "200" and data.get("type") == "after_pay.v1" and isinstance(payment, dict):
        return "payment.status %s, from %s, to %s, amount %s, token %s" % tuple(shown(payment.get(k)) for k in ("status", "from", "to", "amount", "asset"))
    if code is None:
        return "UNREADABLE: vet402 did not answer. This says nothing about the payment. Run it again."
    return "UNREADABLE: HTTP %s, error %s. This says nothing about the payment." % (code, shown(data.get("error", "not-given")))

print(answer())`)}
fi`;

// 売り手の返す転送は追わず、20 秒で切る。売り手の文は 1 行に畳み、制御文字と ASCII の外を見える字に変えて出す。
export const READ_402 = `IFS= read -r SELLER <<'END_OF_SELLER'
https://vet402.com/api/v1/billing/pro/keyless
END_OF_SELLER
METHOD=POST
printf 'Terms written by the seller: '
curl -sS --max-time 20 -D - -o /dev/null -X "$METHOD" --url "$SELLER" | LC_ALL=C grep -i '^payment-required:' | cut -d' ' -f2 | tr -d '\\r' \\
  | base64 -d | LC_ALL=C tr -s ' \\t\\r\\n' ' ' | LC_ALL=C cat -v; echo`;

/** 402 の本文に条件を置く売り手（v1）を読む。これだけで動くように、売り手の URL とメソッドをここでも受ける。 */
export const READ_402_BODY = `IFS= read -r SELLER <<'END_OF_SELLER'
https://vet402.com/api/v1/billing/pro/keyless
END_OF_SELLER
METHOD=POST
printf 'Body written by the seller: '
curl -sS --max-time 20 -X "$METHOD" --url "$SELLER" | LC_ALL=C tr -s ' \\t\\r\\n' ' ' | LC_ALL=C cat -v; echo`;

export const BALANCE_CHECK = `${python(`WALLET=${SAMPLE_PAYER}`, `import json, os, re, urllib.request

wallet = os.environ["WALLET"]
try:
    if re.fullmatch("0x[0-9a-fA-F]{40}", wallet) is None:
        raise ValueError("not an address")
    call = {"to": "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", "data": "0x70a08231" + wallet[2:].rjust(64, "0")}
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "eth_call", "params": [call, "latest"]}).encode()
    request = urllib.request.Request("https://mainnet.base.org", body, {"content-type": "application/json", "user-agent": "x402-check"})
    units = int(json.loads(urllib.request.urlopen(request, timeout=20).read())["result"], 16)
    print("%s holds %d USDC units on Base (1000000 is 1 USDC)" % (wallet, units))
except Exception:
    print("UNREADABLE: the balance was not read. Check the address and run this again.")`)}`;
