// ============================================================
// /docs/python.md: 公式の x402（PyPI）と async の httpx で、払う前に vet402 に聞く、そのまま動く Python（2026-12-29）。
// tests/python-page-1229.test.ts がこの文字列を取り出し、手元の店と手元の vet402 で、止まり方ごとに別の process として動かす。
// 確認は x402 の transport の内側に置く。x402 は渡された 402 の中身だけに署名するので、通った offer だけを載せて作り直した 402 を渡す。
// 入口: renderPythonMarkdown、PYTHON_X402_VERSION、PYTHON_PROGRAM。
// ============================================================
/** 頁と試験が使う、PyPI の x402 の版。上げる時は試験を新しい版で通す。 */
export const PYTHON_X402_VERSION = "2.32.0";

export const PYTHON_PROGRAM = `# /// script
# requires-python = ">=3.10"
# dependencies = ["x402[evm,httpx]==${PYTHON_X402_VERSION}"]
# ///
import asyncio, base64, json, os, pathlib, re, sys

import httpx
from eth_account import Account
from x402 import x402Client
from x402.http.clients.httpx import x402AsyncTransport
from x402.mechanisms.evm.exact import ExactEvmScheme

URL = "https://api.example.com/v1/quote"
MAX_UNITS = 50_000  # 0.05 USDC
NETWORK = "eip155:8453"  # Base
USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913"
PRESIGN = "https://vet402.com/api/v1/check/presign"
PENDING = pathlib.Path(__file__ + ".pending").absolute()
NEXT = f"""See payTo in {PENDING}
Look for the transfer in the wallet, then at https://vet402.com/tx/base/<hash>
It can arrive until maxTimeoutSeconds after signing. Then delete the file."""


class Refused(Exception):
    """Nothing was signed."""


class Vet402Transport(httpx.AsyncHTTPTransport):
    """x402AsyncTransport signs what this returns."""

    signing = sent = False

    async def handle_async_request(self, request):
        paid = x402AsyncTransport.RETRY_KEY in request.extensions
        self.sent |= paid
        response = await super().handle_async_request(request)
        if response.status_code != 402 or paid:
            return response
        await response.aclose()
        try:
            offer = await passed(request, response.headers.get("payment-required"))
            with open(PENDING, "x") as f:
                self.signing = True
                json.dump({"url": str(request.url), "accepts": offer["accepts"]}, f)
        except Exception as error:
            raise Refused(str(error) or repr(error)) from error
        header = base64.b64encode(json.dumps(offer).encode()).decode()
        return httpx.Response(402, headers={"payment-required": header}, request=request)


async def passed(request, header):
    offer = json.loads(base64.b64decode(header or "e30="))
    if offer.get("x402Version") != 2:
        raise ValueError("The 402 is not x402 version 2.")
    mine = [
        a for a in offer["accepts"]
        if (a["scheme"], a["network"], a["asset"].lower()) == ("exact", NETWORK, USDC)
        and re.fullmatch("[1-9][0-9]*", str(a["amount"])) and int(a["amount"]) <= MAX_UNITS
    ]
    if not mine:
        raise ValueError("No offer in USDC on Base inside MAX_UNITS.")
    challenge = {"x402Version": 2, "accepts": mine}
    ask = {"url": str(request.url), "method": request.method, "challenge": challenge}
    async with httpx.AsyncClient(timeout=15) as vet402:
        answer = await vet402.post(PRESIGN, params={"network": NETWORK}, json=ask)
    check = answer.raise_for_status().json()
    kept = [mine[i] for i in check["matching_accepts"]]
    if check["recommendation"] != "ALLOW" or not kept:
        raise ValueError(check["summary"])
    return {**offer, "accepts": kept}


async def buy(method, url, **request):
    if PENDING.exists():
        raise Refused(f"An earlier payment has no known result. {NEXT}")
    account = Account.from_key(os.environ["EVM_PRIVATE_KEY"])
    client = x402Client().register(NETWORK, ExactEvmScheme(account))
    gate = Vet402Transport()
    transport = x402AsyncTransport(client, gate)
    async with httpx.AsyncClient(transport=transport, timeout=600) as http:
        call = asyncio.create_task(http.request(method, url, **request))
        try:
            await asyncio.wait({call}, timeout=120)
            if not (call.done() or gate.signing):
                raise Refused("No answer in 120 s.")
            response = await asyncio.wait_for(call, 600)
        finally:
            call.cancel()
            if gate.signing and not gate.sent:
                PENDING.unlink(missing_ok=True)  # unsent
    if gate.sent and response.is_success:
        PENDING.unlink(missing_ok=True)
    return response


if __name__ == "__main__":
    try:
        response = asyncio.run(buy("GET", URL))
        print(response.text)
        why = "" if response.is_success else f"HTTP {response.status_code}."
    except Refused as error:
        sys.exit(f"Refused. {error}")
    except Exception as error:
        why = f"No answer. {error!r}."
    if why and PENDING.exists():
        why += f" The wallet may have paid. {NEXT}"
    sys.exit(why or 0)`;

export function renderPythonMarkdown(): string {
  return `# Check an x402 seller before you pay, in Python

The official \`x402\` with async \`httpx\`.

1. Save as \`buy.py\`, set \`URL\` and \`MAX_UNITS\`.
2. Put a wallet key with USDC on Base in \`EVM_PRIVATE_KEY\`.
3. \`uv run buy.py\`, or \`pip install "x402[evm,httpx]==${PYTHON_X402_VERSION}"\` and \`python buy.py\`.

\`\`\`python
${PYTHON_PROGRAM}
\`\`\`

It signs when vet402 answers ALLOW and an offer has the recipient, network and asset of the last delivered purchase, at that price or less, inside \`MAX_UNITS\`.

On WARN, BLOCK, NO RECORD, NOT CHECKED (no vet402 answer) or a version 1 402 it signs nothing and prints \`Refused.\`

- vet402 receives the URL, method and offers, not your key, headers, body or signature. Not for a URL that holds a key.
- Each run pays again. After a payment with no good answer, \`buy.py.pending\` stays and the next run signs nothing.
- Run \`buy.py\` twice at once and the second is refused.
- From \`requests\` or sync code, call \`asyncio.run(buy("POST", url, json={...}))\`.
- \`x402\` refuses above 1 USDC until you call \`set_spend_controls\`.
- No Solana.
`;
}
