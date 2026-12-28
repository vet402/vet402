// /blog/how-to-check-an-x402-api-before-paying の本文。見本の値は samples.ts から。
import { KEYLESS_DAILY_CHECK_LIMIT_LABEL } from "@/lib/keyless-daily/config";
import { SELLER_SAMPLE as S } from "./samples";
import { utcText, type AnswerBlock } from "./types";

const READ_TERMS = `curl -sL -D - -o /dev/null 'https://vet402.com/api/v1/paid/find?q=weather' | grep -i '^payment-required:' | cut -d' ' -f2 | tr -d '\\r' | base64 -d`;

export const CHECK_SAMPLE_CURL = `curl -sL 'https://vet402.com/api/v1/check?url=${S.url}&method=${S.method}'`;

/** 手順 1〜3 の台本（python3 の標準の部品だけ）。払わない・署名しない。 */
export const BEFORE_PAY_SCRIPT = `import base64, json, sys, urllib.error, urllib.parse, urllib.request

url, method, cap_usd = sys.argv[1], sys.argv[2], float(sys.argv[3])
BASE, USDC = "eip155:8453", "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913"

def stop(why):
    sys.exit("STOP: " + why)

def fetch(u, m="GET"):
    req = urllib.request.Request(u, data=b"{}" if m == "POST" else None, method=m,
        headers={"content-type": "application/json", "user-agent": "before-pay"})
    try:
        r = urllib.request.urlopen(req, timeout=20)
    except urllib.error.HTTPError as e:
        r = e
    if r.geturl() != u: stop("redirected")
    return r.status, r.headers, r.read()

if not url.startswith("https://"): stop("plain http")
status, headers, body = fetch(url, method)
if status != 402: stop(f"HTTP {status}, no payment request")
raw = headers.get("payment-required")
offers = json.loads(base64.b64decode(raw) if raw else body)["accepts"]
offer = next((a for a in offers if a["scheme"] == "exact" and a["network"] == BASE
    and a["asset"].lower() == USDC), None)
if not offer: stop("no exact USDC offer on Base")
if int(offer["amount"]) > cap_usd * 1e6: stop("price above my cap")

query = urllib.parse.urlencode({"url": url, "method": method, "network": BASE})
status, _, body = fetch("https://vet402.com/api/v1/check?" + query)
if status != 200: stop(f"no record read, HTTP {status}")
record = json.loads(body)
if record.get("recommendation") != "ALLOW":
    stop(f"vet402 says {record.get('recommendation')} {record.get('reason_codes')}")
seen = record.get("verified_terms") or {}
if seen.get("network") != BASE or seen.get("asset", "").lower() != USDC:
    stop("no delivered USDC purchase on Base to compare")
if seen.get("pay_to", "").lower() != offer["payTo"].lower():
    stop("payTo differs from the last delivered purchase")
if int(offer["amount"]) > int(seen["amount"]): stop("price is above the last delivered purchase")
print("PASS", offer["payTo"], int(offer["amount"]) / 1e6, "USDC")`;

/** 台本が見本の売り手に出した行。 */
export const BEFORE_PAY_PASS = `PASS ${S.payTo} ${S.priceUsd} USDC`;

export const BEFORE_PAYING_BLOCKS: readonly AnswerBlock[] = [
  {
    kind: "p",
    text: "Send one unpaid request to the URL and read the 402: it names the price, the network and the address that would be paid. Then ask `GET https://vet402.com/api/v1/check?url=<the x402 URL>`, which needs no key and shows what came back if vet402 has paid that URL. Sign only if it says `ALLOW`, its terms match the 402 and the price is under your own cap.",
  },
  { kind: "p", text: "I build vet402. The lookup in step 3 is mine, and the other steps work without it." },
  { kind: "h2", text: "1. Read the terms without paying" },
  {
    kind: "p",
    text: "A valid unpaid request to an x402 URL gets HTTP 402 with the terms. This line reads the terms of one of vet402's own paid endpoints and pays nothing:",
  },
  { kind: "code", lang: "bash", label: "Read the terms in a 402", code: READ_TERMS },
  {
    kind: "p",
    text: "In x402 v2 the terms are base64 JSON in the `PAYMENT-REQUIRED` header. Older v1 sellers put them in the body and call the price `maxAmountRequired`. Look at `amount`, `asset`, `network`, `scheme` and `payTo` in each entry of `accepts`. Without a valid 402 there is nothing to sign.",
  },
  { kind: "h2", text: "2. Apply your own limits" },
  {
    kind: "p",
    text: "Set the cap in code, outside the prompt. USDC on Base has 6 decimals, so an `amount` of `2000` is 0.002 USDC. Refuse plain `http` and any `asset` you do not know. Keep a total per day too, because many small payments can pass a per-call cap.",
  },
  {
    kind: "p",
    text: "If you have paid this URL before, compare `payTo` with the address you paid. When it has changed, stop and ask the seller through a channel you already trust.",
  },
  { kind: "h2", text: "3. Look up what happened when vet402 paid" },
  { kind: "p", text: "vet402 buys from x402 sellers with its own money and publishes each result:" },
  { kind: "code", lang: "bash", label: "Check a URL with vet402", code: CHECK_SAMPLE_CURL },
  {
    kind: "p",
    text: `On ${utcText(S.checkedAt)} this answered \`${S.recommendation}\`, based on a purchase delivered on ${S.deliveredOn}. Your answer can differ: once the last delivery is more than 30 days old, the best answer is \`WARN\` with the reason code \`l1_stale\`, until vet402 buys there again.`,
  },
  {
    kind: "table",
    label: "Fields in the check answer",
    head: ["Field", "What it tells you"],
    rows: [
      ["`recommendation`", "`ALLOW`, `WARN` or `BLOCK`. Hold the payment on `WARN` and do not pay on `BLOCK`. `reason_codes` says why"],
      ["`evidence_age`", "When content last came back, and how many days ago"],
      ["`delivery`", "vet402's paid attempts and deliveries in the last 30 days"],
      ["`verified_terms`", "payTo, asset, network and amount of the last purchase that delivered"],
      ["`not_in_catalog: true`", "vet402 has no record of the URL. That says nothing bad about the seller"],
    ],
  },
  { kind: "p", text: "No record is not an `ALLOW`. An error in place of an answer means the URL was not checked." },
  {
    kind: "p",
    text: `The first ${KEYLESS_DAILY_CHECK_LIMIT_LABEL} calls per IP each UTC day are free. After that, a URL with a verdict gets a 402 with a price, and a client that pays 402s automatically will pay it. Over MCP, \`check_x402_seller\` at \`https://vet402.com/mcp\` gives the same record outside that count.`,
  },
  { kind: "h2", text: "4. Plan for an empty answer" },
  {
    kind: "p",
    text: "By default the `exact` scheme settles after the seller's handler succeeds. If the offer has `extra.paymentFlow` set to `upfront`, the money moves first and a failed call stays charged. Start with a small payment and save the `PAYMENT-RESPONSE` header. Read the body before you mark the task done, because a 200 can carry an empty or wrong answer.",
  },
  { kind: "h2", text: "Steps 1 to 3 as a script" },
  {
    kind: "p",
    text: "Python 3, standard library, no key. It covers USDC on Base and stops on anything else. It sends unpaid requests and signs nothing. Your stored `payTo` and your total per day stay in your own code.",
  },
  { kind: "code", lang: "python", label: "before_pay.py", code: BEFORE_PAY_SCRIPT },
  { kind: "code", lang: "bash", label: "Run before_pay.py", code: `python3 before_pay.py ${S.url} ${S.method} ${S.capUsd}` },
  {
    kind: "p",
    text: `On ${utcText(S.checkedAt)} it printed \`${BEFORE_PAY_PASS}\`. When the record has gone stale it prints \`STOP: vet402 says WARN\` and the reason codes.`,
  },
  {
    kind: "p",
    text: "PASS describes past purchases, and the next one can differ. Many x402 clients fetch the terms again before signing, so make your signer refuse an offer whose `payTo`, network, asset or amount differs from what passed.",
  },
  { kind: "p", text: "If you paid and got an error or nothing, check the chain before you sign again: https://vet402.com/errors" },
  { kind: "p", text: `Commands and answers checked on ${utcText(S.checkedAt)}.` },
];
