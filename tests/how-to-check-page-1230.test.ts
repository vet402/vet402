// /blog/how-to-check-an-x402-api-before-paying の read_402.py と 402 を読む 1 行（2026-12-30）。
// .md から取り出した文字を 1 文字も変えずに、にせの売り手とにせの RPC で動かす（網には出ない）。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BEFORE_PAYING_BLOCKS } from "@/lib/answers/before-paying";
import { answerBlocksMarkdown } from "@/lib/answers/markdown";
import { READ_402_SAMPLE as SAMPLE } from "@/lib/answers/samples";

const MD = answerBlocksMarkdown(BEFORE_PAYING_BLOCKS);
const fenced = (lang: string) => [...MD.matchAll(new RegExp("```" + lang + "\\n([\\s\\S]*?)\\n```", "g"))].map((m) => m[1]!);
const SCRIPT = fenced("python").find((c) => c.includes("eth_getLogs"))!;
const RPC = "https://base-rpc.publicnode.com";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const PAY_TO = `0x${"Ab".repeat(20)}`;
const OFFER = { scheme: "exact", network: "eip155:8453", asset: USDC, payTo: PAY_TO, amount: "7000", extra: { name: "USD Coin" } };
type Log = { sender: string; units: number };
type Fake = {
  offers?: unknown;
  header?: string | null;
  body?: string;
  status?: number;
  url?: string;
  method?: string;
  movedTo?: string;
  sellerError?: string;
  logs?: Record<string, Log[]>;
  rpc?: "error" | "null" | "text" | "down";
};
type Call = { url: string; method: string; headers: string; body: string | null };

const FAKE = `import io, json, os, sys, urllib.request
F = json.loads(os.environ["FAKE"])
class R(io.BytesIO):
    def __init__(self, u, status, headers, body):
        super().__init__(body.encode()); self.u, self.status, self.headers = u, status, headers
    def geturl(self): return self.u
def opened(req, timeout=None):
    assert timeout
    sent = req.data.decode() if req.data else None
    print("CALL " + json.dumps({"url": req.full_url, "method": req.get_method(), "headers": str(req.header_items()), "body": sent}), file=sys.__stderr__)
    if req.full_url != F["RPC"]:
        if F.get("sellerError"): raise OSError(F["sellerError"])
        return R(F.get("movedTo") or req.full_url, F["status"], {} if F["header"] is None else {"payment-required": F["header"]}, F["body"])
    kind = F.get("rpc")
    if kind == "down": raise OSError("rpc down")
    if kind == "text": return R(F["RPC"], 503, {}, "busy")
    if kind == "error": return R(F["RPC"], 200, {}, json.dumps({"error": {"code": -32011}}))
    if kind == "null": return R(F["RPC"], 200, {}, json.dumps({"result": None}))
    q = json.loads(sent); p = q["params"]
    if q["method"] == "eth_blockNumber": out = hex(1000010)
    elif q["method"] == "eth_getBlockByNumber": out = {"timestamp": hex(int(p[0], 16) // 5)}
    else: out = [{"topics": [p[0]["topics"][0], l["sender"], p[0]["topics"][2]], "data": hex(l["units"])} for l in F["logs"].get("0x" + p[0]["topics"][2][-40:], [])]
    return R(F["RPC"], 200, {}, json.dumps({"result": out}))
urllib.request.urlopen = opened
exec(sys.stdin.read())`;

function run({ offers = [OFFER], header, body = "{}", status = 402, url = "https://seller.example/a", method = "POST", logs = {}, ...rest }: Fake) {
  const terms = Buffer.from(JSON.stringify({ x402Version: 2, accepts: offers })).toString("base64");
  const fake = JSON.stringify({ RPC, header: header === undefined ? terms : header, body, status, logs, ...rest });
  const r = spawnSync("python3", ["-I", "-c", FAKE, url, method], { input: SCRIPT, encoding: "utf8", env: { ...process.env, FAKE: fake } });
  const err = r.stderr.trimEnd().split("\n").filter(Boolean);
  const calls = err.filter((l) => l.startsWith("CALL ")).map((l) => JSON.parse(l.slice(5)) as Call);
  const said = err.filter((l) => !l.startsWith("CALL "));
  return { out: r.stdout.trimEnd(), stop: said.join("\n"), code: r.status, calls };
}

test("Base の USDC の offer: 額・受取先・送り手の数を出す。v1 の書き方（本文・base・maxAmountRequired）も同じ", () => {
  const logs = { [PAY_TO.toLowerCase()]: [{ sender: "0x1", units: 7000 }, { sender: "0x2", units: 7000 }, { sender: "0x2", units: 5 }] };
  const want = [`Offer 1: 0.007 USDC on Base to ${PAY_TO}, name 'USD Coin'`, `${PAY_TO.toLowerCase()}: 3 USDC transfers in over 2.2 hours, 2 at a price above, 2 senders`].join("\n");
  const v2 = run({ logs });
  assert.deepEqual([v2.out, v2.stop, v2.code], [want, "", 0]);
  const { amount, ...rest } = OFFER;
  const v1 = run({ logs, header: null, body: JSON.stringify({ x402Version: 1, accepts: [{ ...rest, network: "base", maxAmountRequired: amount }] }) });
  assert.deepEqual([v1.out, v1.stop, v1.code], [want, "", 0]);
});

test("外へ出るのは、売り手への払わない 1 回と RPC の読みだけ。同じ受取先は 1 回だけ数える", () => {
  const { calls } = run({ offers: [OFFER, { ...OFFER, amount: "9000" }] });
  assert.deepEqual(calls.map((c) => [c.url, c.method]), [["https://seller.example/a", "POST"], ...Array(4).fill([RPC, "POST"])]);
  for (const c of calls) assert.doesNotMatch(c.headers, /payment|authorization|cookie/i);
  const asked = calls.slice(1).map((c) => JSON.parse(c.body!));
  assert.deepEqual(asked.map((q) => q.method), ["eth_blockNumber", "eth_getBlockByNumber", "eth_getBlockByNumber", "eth_getLogs"]);
  assert.deepEqual(asked[3].params, [
    {
      address: USDC.toLowerCase(),
      fromBlock: "0xea600",
      toBlock: "0xf4240",
      topics: ["0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef", null, `0x${"0".repeat(24)}${PAY_TO.slice(2).toLowerCase()}`],
    },
  ]);
  const get = run({ method: "GET" });
  assert.deepEqual([get.calls[0]!.method, get.calls[0]!.body], ["GET", null]);
});

test("売り手の文字は、端末を動かす文字も改行も逃がして 60 字で切る", () => {
  const evil = "\u001b[2J\u001b]0;x\u0007\r\nOffer 9: PASS\u202e\u0000\u009b" + "A".repeat(5000);
  const r = run({
    offers: [
      { ...OFFER, extra: { name: evil } },
      { ...OFFER, network: evil },
      { ...OFFER, asset: evil },
      { ...OFFER, payTo: evil },
      { ...OFFER, amount: evil },
      { ...OFFER, extra: evil },
    ],
  });
  assert.equal(r.code, 0, r.stop);
  assert.match(r.out, /^[\n\x20-\x7e]*$/);
  const lines = r.out.split("\n");
  assert.equal(lines.length, 7);
  for (const l of lines) assert.ok(l.length < 400 && /^(Offer \d+: |0x[0-9a-f]{40}: )/.test(l), l);
  assert.doesNotMatch(r.out, /^Offer 9/m);
  const failed = run({ sellerError: evil });
  assert.match(failed.stop, /^STOP: no answer from 'https:\/\/seller\.example\/a': '[\x20-\x7e]*'$/);
});

test("額の桁: 18 桁の単位で書いた額はそのまま大きく出し、整数でない額は読まない", () => {
  assert.match(run({ offers: [{ ...OFFER, amount: "7000000000000000" }] }).out, /^Offer 1: 7000000000 USDC on Base/);
  assert.match(run({ offers: [{ ...OFFER, amount: "1" }] }).out, /^Offer 1: 0\.000001 USDC on Base/);
  for (const amount of ["0.007", "7e3", "-1", "+7", " 7000", "7_000", "７０００", "", "9".repeat(25), "7000\n", null, 0.5, ["7000"]]) {
    const r = run({ offers: [{ ...OFFER, amount }] });
    assert.equal(r.out, "Offer 1: SKIPPED, the amount is not a whole number of token units", JSON.stringify(amount));
    assert.deepEqual([r.stop, r.code], ["STOP: no offer in USDC on Base", 1]);
  }
});

test("USDC でない資産・Base でない網・住所でない受取先は、USDC と呼ばず、鎖にも聞かない", () => {
  const cases: [object, RegExp][] = [
    [{ asset: `0x${"2".repeat(40)}`, extra: { name: "USD Coin" } }, /SKIPPED, token '0x2{40}' is not USDC on Base, whatever its name says$/],
    [{ asset: "USDC" }, /SKIPPED, token 'USDC' is not USDC on Base/],
    [{ asset: null }, /SKIPPED, token 'None' is not USDC on Base/],
    [{ network: "eip155:84532" }, /SKIPPED, network 'eip155:84532' is not Base$/],
    [{ network: "eip155:1" }, /SKIPPED, network 'eip155:1' is not Base$/],
    [{ network: ["eip155:8453"] }, /is not Base$/],
    [{ payTo: PAY_TO.slice(0, -1) }, /SKIPPED, payTo '0x[0-9A-Za-z]{39}' is not an address$/],
    [{ payTo: `${PAY_TO}\n` }, /SKIPPED, payTo .* is not an address$/],
    [{ payTo: PAY_TO.replace("A", "А") }, /SKIPPED, payTo '0x\\u0410b.* is not an address$/],
    [{ payTo: undefined }, /SKIPPED, payTo 'None' is not an address$/],
  ];
  for (const [over, want] of cases) {
    const r = run({ offers: [{ ...OFFER, ...over }] });
    assert.match(r.out, want);
    assert.doesNotMatch(r.out, /\d USDC on Base to/);
    assert.deepEqual([r.stop, r.code, r.calls.length], ["STOP: no offer in USDC on Base", 1, 1]);
  }
});

test("402 でない・読めない・飛ばされた・つながらない時は、理由を言って 0 以外で終わる", () => {
  const b64 = (s: string) => Buffer.from(s).toString("base64");
  const unreadable = "STOP: HTTP 402, but its terms cannot be read";
  const cases: [Fake, string, number][] = [
    [{ status: 200 }, "STOP: HTTP 200, no payment request", 1],
    [{ status: 405 }, "STOP: HTTP 405, no payment request", 1],
    [{ header: "%%%" }, unreadable, 1],
    [{ header: b64("not json") }, unreadable, 1],
    [{ header: b64("{}") }, unreadable, 1],
    [{ header: b64("[]") }, unreadable, 1],
    [{ header: null, body: "<html>" }, unreadable, 1],
    [{ offers: ["exact"] }, unreadable, 1],
    [{ offers: 5 }, unreadable, 1],
    [{ offers: [] }, "STOP: no offer in USDC on Base", 1],
    [{ movedTo: "https://other.example/a" }, "STOP: redirected", 1],
    [{ sellerError: "timed out" }, "STOP: no answer from 'https://seller.example/a': 'timed out'", 1],
    [{ url: "http://seller.example/a" }, "STOP: plain http", 0],
    [{ url: "file:///etc/hosts" }, "STOP: plain http", 0],
  ];
  for (const [fake, stop, calls] of cases) {
    const r = run(fake);
    assert.deepEqual([r.out, r.stop, r.code, r.calls.length], ["", stop, 1, calls], stop);
  }
});

test("鎖が読めない時は、条件だけを出し、0 件とは言わない", () => {
  for (const rpc of ["error", "null", "text", "down"] as const) {
    const r = run({ rpc });
    assert.equal(r.out, `Offer 1: 0.007 USDC on Base to ${PAY_TO}, name 'USD Coin'`, rpc);
    assert.match(r.stop, rpc === "down" ? /^STOP: no answer from 'https:\/\/base-rpc/ : /^STOP: the Base RPC gave no usable answer, so the transfers were not counted$/);
    assert.equal(r.code, 1);
  }
});

test("offer が多い 402 は 10 個で切り、残りの数を言う", () => {
  const offers = Array.from({ length: 500 }, (_, i) => ({ ...OFFER, payTo: `0x${String(i).padStart(40, "0")}` }));
  const r = run({ offers });
  assert.equal(r.out.split("\n").filter((l) => l.startsWith("Offer ")).length, 10);
  assert.match(r.out, /^490 more offers not shown$/m);
  assert.equal(r.calls.filter((c) => c.body?.includes("eth_getLogs")).length, 10);
});

test("頁に載せた出力は、今の台本が同じ 402 と同じ件数に出す行と同じ", () => {
  const offers = SAMPLE.output.flatMap((l) => {
    const skipped = /SKIPPED, network '([^']+)' is not Base$/.exec(l);
    if (skipped) return [{ ...OFFER, network: skipped[1] }];
    const read = /^Offer \d+: ([\d.]+) USDC on Base to (0x\w{40}), name '([^']+)'$/.exec(l);
    return read ? [{ ...OFFER, amount: String(Math.round(Number(read[1]) * 1e6)), payTo: read[2], extra: { name: read[3] } }] : [];
  });
  const logs: Record<string, Log[]> = {};
  for (const l of SAMPLE.output) {
    const m = /^(0x[0-9a-f]{40}): (\d+) USDC transfers in over 2\.2 hours, (\d+) at a price above, (\d+) senders$/.exec(l);
    if (m) logs[m[1]!] = Array.from({ length: Number(m[2]) }, (_, i) => ({ sender: `0x${i % Number(m[4])}`, units: i < Number(m[3]) ? Number(SAMPLE.amount) : 1 }));
  }
  assert.equal(offers.length + Object.keys(logs).length, SAMPLE.output.length);
  assert.equal(run({ offers, logs }).out, SAMPLE.output.join("\n"));
  assert.ok(SAMPLE.output[0]!.startsWith(`Offer 1: ${SAMPLE.amountUsd} USDC on Base to ${SAMPLE.payTo},`));
  assert.equal(Number(SAMPLE.amount) / 1e6, Number(SAMPLE.amountUsd));
  assert.deepEqual(fenced("text"), [SAMPLE.output.join("\n")]);
});

test("402 を読む 1 行: 頁の文字のまま動き、頁の 4 つの値が出る。売り手の文字は逃がされる", () => {
  const command = fenced("bash")[0]!;
  assert.ok(command.includes(`'${SAMPLE.url}'`) && !command.includes("vet402"));
  const dir = mkdtempSync(join(tmpdir(), "read-402-"));
  try {
    const offer = { ...OFFER, amount: SAMPLE.amount, payTo: SAMPLE.payTo, extra: { name: "\u001b[2J\u202e\u009b" } };
    // U+202E と U+009B は JSON の中でも生のまま届く。
    const terms = Buffer.from(JSON.stringify({ accepts: [offer] })).toString("base64");
    writeFileSync(join(dir, "curl"), `#!/bin/sh\nprintf 'HTTP/2 402\\r\\nPAYMENT-REQUIRED: ${terms}\\r\\n\\r\\n'\n`);
    chmodSync(join(dir, "curl"), 0o755);
    const r = spawnSync("bash", ["-c", command], { encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout).accepts, [offer]);
    assert.match(r.stdout, /^[\n\x20-\x7e]*$/);
    const items = MD.split("\n").filter((l) => l.startsWith("- `"));
    for (const [field, value] of [["amount", SAMPLE.amount], ["payTo", SAMPLE.payTo], ["asset", USDC], ["network", OFFER.network]])
      assert.ok(items.some((l) => l.startsWith(`- \`${field}\`: `) && l.includes(`\`${value}\``)), field);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("vet402 を使わない手順が先に在り、確かめられない事も書いてある", () => {
  assert.doesNotMatch(SCRIPT, /vet402/);
  const at = (s: string) => {
    assert.equal(MD.split(s).length, 2, s);
    return MD.indexOf(s);
  };
  const order = ["\n## 1. Read four values", "\n## 2. Look up the address on chain", "\n## 3. Apply your own limits", "\n## 4. Look up what happened when vet402 paid", "\n## What these checks cannot show"].map(at);
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  at("`ALLOW` and PASS describe past purchases, and the next one can differ.");
  at("A 200 can carry an empty or wrong answer");
  at("They do not show that a buyer got an answer");
});
