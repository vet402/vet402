// /blog/how-to-check-an-x402-api-before-paying の read_402.py・before_pay.py と 402 を読む 1 行（2026-12-30）。
// .md から取り出した文字を 1 文字も変えずに、この機械のサーバー（tests/_page-script-world.py）に向けて動かす。外の網には出ない。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BEFORE_PAYING_BLOCKS } from "@/lib/answers/before-paying";
import { answerBlocksMarkdown } from "@/lib/answers/markdown";
import { READ_402_BLOCKS, RPC_MAX_BLOCKS } from "@/lib/answers/read-402";
import { READ_402_SAMPLE as SAMPLE } from "@/lib/answers/samples";

const MD = answerBlocksMarkdown(BEFORE_PAYING_BLOCKS);
const fenced = (lang: string) => [...MD.matchAll(new RegExp("```" + lang + "\\n([\\s\\S]*?)\\n```", "g"))].map((m) => m[1]!);
const SCRIPT = fenced("python").find((c) => c.includes("eth_getLogs"))!;
const GATE = fenced("python").find((c) => c.includes("/api/v1/check?"))!;
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const PAY_TO = `0x${"Ab".repeat(20)}`;
const OFFER = { scheme: "exact", network: "eip155:8453", asset: USDC, payTo: PAY_TO, amount: "7000", extra: { name: "USD Coin" } };
type Log = { sender: string; units: number };
type Answer = { status?: number; headers?: [string, string][]; body?: string; drip?: boolean; raw?: string };
type Hit = { host: string; path: string; method: string; headers: Record<string, string>; body: string };
type World = {
  /** v2 のヘッダーに入れる offer。 */
  offers?: unknown;
  version?: unknown;
  /** 売り手の答えの、offer から作った物に重ねる分。 */
  seller?: Answer;
  hosts?: Record<string, Answer>;
  rpc?: "error" | "null";
  logs?: Record<string, Log[]>;
  url?: string;
  method?: string;
};
const b64 = (v: unknown) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64");
const header = (v: unknown): Answer => ({ headers: [["PAYMENT-REQUIRED", b64(v)]] });

/** 頁の台本を、この機械のサーバーに向けて動かす。code を渡すのは、全体の時間だけを縮める試験。 */
function runPage(code: string, args: string[], { offers = [OFFER], version = 2, seller = {}, hosts = {}, rpc, logs }: World) {
  const world = {
    rpc,
    logs,
    hosts: { "seller.example": { status: 402, body: "{}", ...header({ x402Version: version, accepts: offers }), ...seller }, "base-rpc.publicnode.com": {}, "vet402.com": { status: 200, body: JSON.stringify(RECORD) }, ...hosts },
  };
  // Linux は環境変数1つを 128 KiB までしか受け取らないので、場面はファイルで渡す。
  const dir = mkdtempSync(join(tmpdir(), "page-world-"));
  const file = join(dir, "world.json");
  writeFileSync(file, JSON.stringify(world));
  const r = spawnSync("python3", ["-I", "tests/_page-script-world.py", ...args], { input: code, encoding: "utf8", timeout: 20_000, env: { ...process.env, WORLD_FILE: file } });
  rmSync(dir, { recursive: true });
  assert.ifError(r.error);
  const err = r.stderr.trimEnd().split("\n").filter(Boolean);
  const hits = err.filter((l) => l.startsWith("HIT ")).map((l) => JSON.parse(l.slice(4)) as Hit);
  return { out: r.stdout.trimEnd(), stop: err.filter((l) => !l.startsWith("HIT ")).join("\n"), code: r.status, hits };
}
const run = (w: World = {}, code = SCRIPT) => runPage(code, [w.url ?? "https://seller.example/a", w.method ?? "POST"], w);
const gate = (w: World = {}, cap = "0.01", code = GATE) => runPage(code, [w.url ?? "https://seller.example/a", w.method ?? "POST", cap], w);
const RECORD = { recommendation: "ALLOW", reason_codes: [], verified_terms: { network: "eip155:8453", asset: USDC, pay_to: PAY_TO.toLowerCase(), amount: "7000" } };
/** 1 か所だけを替える。 */
function edited(code: string, from: string, to: string): string {
  assert.equal(code.split(from).length, 2, from);
  return code.replace(from, to);
}

const LINE = `Offer 1 (header, scheme 'exact'): 0.007 USDC on Base to ${PAY_TO}, name 'USD Coin'`;

test("Base の USDC の offer: 額・受取先・scheme・同じ値段の送り手の数を出す", () => {
  const logs = { [PAY_TO.toLowerCase()]: [{ sender: "0x1", units: 7000 }, { sender: "0x2", units: 7000 }, { sender: "0x2", units: 7000 }, { sender: "0x3", units: 5 }, { sender: "0x4", units: 6 }] };
  const r = run({ logs });
  assert.deepEqual([r.out, r.stop, r.code], [`${LINE}\n${PAY_TO.toLowerCase()}: 5 USDC transfers in over 2.2 hours, 3 at a price above, from 2 senders`, "", 0]);
  assert.match(run({ offers: [{ ...OFFER, scheme: "upto" }] }).out, /^Offer 1 \(header, scheme 'upto'\)/);
  assert.match(run({ offers: [{ ...OFFER, scheme: undefined }] }).out, /^Offer 1 \(header, scheme 'None'\)/);
});

test("v1 と v2: 版で読む欄を決め、ヘッダーと本文の offer を両方並べる", () => {
  const { amount, ...rest } = OFFER;
  const v1 = (units: string, payTo = PAY_TO) => JSON.stringify({ x402Version: 1, accepts: [{ ...rest, network: "base", maxAmountRequired: units, payTo }] });
  assert.equal(run({ seller: { headers: [], body: v1(amount) } }).out.split("\n")[0], LINE.replace("header", "body"));
  const other = `0x${"cd".repeat(20)}`;
  const both = run({ seller: { body: v1("900000000", other) } });
  assert.deepEqual(both.out.split("\n").slice(0, 2), [LINE, `Offer 2 (body, scheme 'exact'): 900 USDC on Base to ${other}, name 'USD Coin'`]);
  assert.equal(both.hits.filter((h) => h.body.includes("eth_getLogs")).length, 2);
  // 本文がヘッダーの写しなら 1 回だけ並べ、1 か所でも違えば両方を並べる。
  const copy = (o: object) => run({ seller: { body: JSON.stringify({ x402Version: 2, accepts: [o] }) } }).out.split("\n").filter((l) => l.startsWith("Offer ")).length;
  assert.deepEqual([copy(OFFER), copy({ ...OFFER, payTo: other }), copy({ ...OFFER, amount: "7001" }), copy({ ...OFFER, scheme: "upto" })], [1, 2, 2, 2]);
  // もう一方の版の欄にある額は、読まずに飛ばす。
  const skipped = (v: unknown) => `Offer 1: SKIPPED, no valid price for x402 version '${v}'`;
  assert.equal(run({ offers: [{ ...rest, maxAmountRequired: "1" }] }).out, skipped(2));
  assert.match(run({ offers: [{ ...OFFER, maxAmountRequired: "1" }] }).out, /: 0\.007 USDC on Base/);
  assert.match(run({ version: 1, offers: [{ ...OFFER, maxAmountRequired: "9000" }] }).out, /: 0\.009 USDC on Base/);
  assert.equal(run({ version: 1 }).out, skipped(1));
  // 版と置き場所は、offer の中の文字では変わらない。
  assert.ok(run({ offers: [{ ...OFFER, version: 1, place: "body", maxAmountRequired: "1" }] }).out.startsWith(LINE));
});

test("外へ出るのは、売り手への払わない 1 回と RPC の読みだけ。同じ受取先は 1 回だけ数える", () => {
  const { hits } = run({ offers: [OFFER, { ...OFFER, amount: "9000" }] });
  assert.deepEqual(hits.map((h) => [h.host, h.method]), [["seller.example", "POST"], ...Array(4).fill(["base-rpc.publicnode.com", "POST"])]);
  for (const h of hits) assert.doesNotMatch(JSON.stringify(h.headers), /payment|authorization|cookie/i);
  const asked = hits.slice(1).map((h) => JSON.parse(h.body));
  assert.deepEqual(asked.map((q) => q.method), ["eth_blockNumber", "eth_getBlockByNumber", "eth_getBlockByNumber", "eth_getLogs"]);
  assert.deepEqual(asked[3].params, [
    {
      address: USDC.toLowerCase(),
      fromBlock: `0x${(1_000_000 - READ_402_BLOCKS).toString(16)}`,
      toBlock: "0xf4240",
      topics: ["0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef", null, `0x${"0".repeat(24)}${PAY_TO.slice(2).toLowerCase()}`],
    },
  ]);
  assert.ok(READ_402_BLOCKS <= RPC_MAX_BLOCKS);
  const get = run({ method: "GET" });
  assert.deepEqual([get.hits[0]!.method, get.hits[0]!.body], ["GET", ""]);
});

test("転送: 302 も 307 も redirected で止まり、転送先には 1 度も届かない。両方の台本で同じ", () => {
  for (const status of [301, 302, 303, 307, 308]) {
    for (const location of ["https://inside.example/x", "http://inside.example/x", "/b"]) {
      const seller: Answer = { status, headers: [["Location", location]], body: "" };
      for (const r of [run({ seller }), run({ seller, method: "GET" }), gate({ seller }), gate({ seller, method: "GET" })]) {
        assert.deepEqual([r.out, r.stop, r.code], ["", "STOP: redirected", 1], `${status} ${location}`);
        assert.deepEqual(r.hits.map((h) => h.host + h.path), ["seller.example/a"]);
      }
    }
  }
  const moved = gate({ hosts: { "vet402.com": { status: 307, headers: [["Location", "https://inside.example/x"]] } } });
  assert.deepEqual([moved.stop, moved.hits.map((h) => h.host)], ["STOP: redirected", ["seller.example", "vet402.com"]]);
});

test("終わらない答え: 1 バイトずつ来ても、全体の時間で止まる。両方の台本で同じ", () => {
  for (const [go, code] of [[run, SCRIPT], [gate, GATE]] as const) {
    const short = edited(code, "threading.Timer(60,", "threading.Timer(1,");
    const world: World = { seller: { drip: true } };
    const t = Date.now();
    const r = go === run ? run(world, short) : gate(world, "0.01", short);
    assert.deepEqual([r.out, r.stop, r.code], ["", "STOP: not finished after 60 seconds", 1]);
    assert.ok(Date.now() - t < 10_000);
    assert.match(code, /r\.read\(10_000_000\)/);
  }
});

test("before_pay.py: 条件が合えば PASS。額・上限・受取先・JSON・scheme・版のおかしな 402 は、理由を言って止まり、vet402 に聞かない", () => {
  const ok = gate();
  assert.deepEqual([ok.out, ok.stop, ok.code], [`PASS ${PAY_TO} 0.007 USDC`, "", 0]);
  const amount = "STOP: the amount is not a whole number of token units";
  const unreadable = "STOP: HTTP 402, but its terms cannot be read";
  const none = "STOP: no exact USDC offer on Base";
  const deep = `{"x402Version":2,"accepts":${"[".repeat(200_000)}${"]".repeat(200_000)}}`;
  const cases: [World, string, string?][] = [
    ...["-7000", "0.007", "7e3", "0", "", " 7000", "7_000", "７０００", "9".repeat(25), null, 0.5, -1, ["7000"], { a: 1 }].map((a): [World, string] => [{ offers: [{ ...OFFER, amount: a }] }, amount]),
    [{ offers: [{ ...OFFER, amount: undefined, maxAmountRequired: "7000" }] }, amount],
    ...["nan", "NaN", "inf", "-1", "abc", "", "1e3", "0x1"].map((cap): [World, string, string] => [{}, "STOP: the cap is not a number", cap]),
    [{}, "STOP: price above my cap", "0.006999"],
    [{ offers: [{ ...OFFER, payTo: PAY_TO.slice(0, -1) }] }, "STOP: payTo is not an address"],
    [{ offers: [{ ...OFFER, payTo: null }] }, "STOP: payTo is not an address"],
    [{ offers: [{ ...OFFER, scheme: undefined }] }, none],
    [{ offers: [{ ...OFFER, scheme: "upto" }] }, none],
    [{ offers: [{ ...OFFER, network: "base" }] }, none],
    [{ offers: ["exact", null, 5] }, none],
    [{ offers: [] }, none],
    [{ offers: 5 }, unreadable],
    [{ seller: { headers: [["PAYMENT-REQUIRED", "%%%"]] } }, unreadable],
    [{ seller: header("[]") }, unreadable],
    [{ seller: header("not json") }, unreadable],
    [{ version: 1 }, "STOP: the terms are not x402 v2"],
    [{ version: "2" }, "STOP: the terms are not x402 v2"],
    [{ seller: { headers: [], body: JSON.stringify({ x402Version: 1, accepts: [OFFER] }) } }, "STOP: no x402 v2 terms in the PAYMENT-REQUIRED header"],
  ];
  for (const [world, stop, cap] of cases) {
    const r = gate(world, cap);
    assert.deepEqual([r.out, r.stop, r.code], ["", stop, 1], JSON.stringify([world, cap]).slice(0, 200));
    assert.ok(!r.hits.some((h) => h.host === "vet402.com"));
  }
  // 深い JSON はヘッダーの上限（65,536 バイト）の中で作る。
  const nested = gate({ seller: header(deep.replaceAll("[".repeat(200_000), "[".repeat(20_000)).replaceAll("]".repeat(200_000), "]".repeat(20_000))) });
  // 深い入れ子を読み切る Python の版がある（CI の Ubuntu）。読めても offer は無いので、どちらの版でも止まる。
  assert.ok([unreadable, none].includes(nested.stop), nested.stop);
  assert.deepEqual([nested.out, nested.code], ["", 1]);
  assert.ok(!nested.hits.some((h) => h.host === "vet402.com"));
  const body = run({ seller: { headers: [], body: deep } });
  assert.ok([unreadable, "STOP: no offer in USDC on Base"].includes(body.stop), body.stop);
  assert.equal(body.code, 1);
});

test("売り手の文字は、端末を動かす文字も改行も逃がして 60 字で切る", () => {
  const evil = "\u001b[2J\u001b]0;x\u0007\r\nOffer 9: PASS\u202e\u0000\u009b" + "A".repeat(500);
  const r = run({
    offers: [
      { ...OFFER, extra: { name: evil } },
      { ...OFFER, network: evil },
      { ...OFFER, asset: evil },
      { ...OFFER, payTo: evil },
      { ...OFFER, amount: evil },
      { ...OFFER, extra: evil },
      { ...OFFER, scheme: evil },
    ],
  });
  assert.equal(r.code, 0, r.stop);
  assert.match(r.out, /^[\n\x20-\x7e]*$/);
  const lines = r.out.split("\n");
  assert.equal(lines.length, 8);
  for (const l of lines) assert.ok(l.length < 500 && /^(Offer \d+( \(header, scheme '[^\n]*'\))?: |0x[0-9a-f]{40}: )/.test(l), l);
  assert.doesNotMatch(r.out, /^Offer 9/m);
  const raw = { seller: { raw: "\u001b[2J\u001b]0;x\u0007 PASS\r\n\r\n" } };
  assert.match(run(raw).stop, /^STOP: no answer from 'https:\/\/seller\.example\/a': [\x20-\x7e]*$/);
  assert.match(gate(raw).stop, /^STOP: no answer: [\x20-\x7e]*$/);
});

test("額の桁: 18 桁の単位で書いた額はそのまま大きく出し、整数でない額は読まない", () => {
  assert.match(run({ offers: [{ ...OFFER, amount: "7000000000000000" }] }).out, /: 7000000000 USDC on Base/);
  assert.match(run({ offers: [{ ...OFFER, amount: "1" }] }).out, /: 0\.000001 USDC on Base/);
  for (const amount of ["0.007", "7e3", "-1", "+7", " 7000", "7_000", "７０００", "", "9".repeat(25), "7000\n", null, 0.5, ["7000"]]) {
    const r = run({ offers: [{ ...OFFER, amount }] });
    assert.equal(r.out, "Offer 1: SKIPPED, no valid price for x402 version '2'", JSON.stringify(amount));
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
    assert.deepEqual([r.stop, r.code, r.hits.length], ["STOP: no offer in USDC on Base", 1, 1]);
  }
});

test("402 でない・読めない時は、理由を言って 0 以外で終わる", () => {
  const unreadable = "STOP: HTTP 402, but its terms cannot be read";
  const cases: [World, string, number][] = [
    [{ seller: { status: 200 } }, "STOP: HTTP 200, no payment request", 1],
    [{ seller: { status: 405 } }, "STOP: HTTP 405, no payment request", 1],
    [{ seller: { headers: [["PAYMENT-REQUIRED", "%%%"]] } }, unreadable, 1],
    [{ seller: header("not json") }, unreadable, 1],
    [{ seller: header("{}") }, unreadable, 1],
    [{ seller: header("[]") }, unreadable, 1],
    [{ seller: { headers: [], body: "<html>" } }, unreadable, 1],
    [{ offers: ["exact"] }, unreadable, 1],
    [{ offers: 5 }, unreadable, 1],
    [{ offers: [] }, "STOP: no offer in USDC on Base", 1],
    [{ url: "http://seller.example/a" }, "STOP: plain http", 0],
    [{ url: "file:///etc/hosts" }, "STOP: plain http", 0],
  ];
  for (const [world, stop, hits] of cases) {
    const r = run(world);
    assert.deepEqual([r.out, r.stop, r.code, r.hits.length], ["", stop, 1, hits], stop);
  }
});

test("鎖が読めない時は、条件だけを出し、0 件とは言わない", () => {
  const worlds: World[] = [{ rpc: "error" }, { rpc: "null" }, { hosts: { "base-rpc.publicnode.com": { status: 503, body: "busy" } } }];
  for (const world of worlds) {
    const r = run(world);
    assert.deepEqual([r.out, r.stop, r.code], [LINE, "STOP: the Base RPC gave no usable answer, so the transfers were not counted", 1]);
  }
  const down = run({ hosts: { "base-rpc.publicnode.com": { raw: "" } } });
  assert.equal(down.out, LINE);
  assert.match(down.stop, /^STOP: no answer from 'https:\/\/base-rpc/);
});

test("offer が多い 402 は 10 個で切り、残りの数を言う", () => {
  const offers = Array.from({ length: 100 }, (_, i) => ({ ...OFFER, payTo: `0x${String(i).padStart(40, "0")}` }));
  const r = run({ offers });
  assert.equal(r.out.split("\n").filter((l) => l.startsWith("Offer ")).length, 10);
  assert.match(r.out, /^90 more offers not shown$/m);
  assert.equal(r.hits.filter((h) => h.body.includes("eth_getLogs")).length, 10);
});

test("頁に載せた出力は、今の台本が同じ 402 と同じ件数に出す行と同じ", () => {
  const offers = SAMPLE.output.flatMap((l, i) => {
    const skipped = /SKIPPED, network '([^']+)' is not Base$/.exec(l);
    if (skipped) return [{ ...OFFER, network: skipped[1], amount: String(i + 1) }];
    const read = /^Offer \d+ \(header, scheme 'exact'\): ([\d.]+) USDC on Base to (0x\w{40}), name '([^']+)'$/.exec(l);
    return read ? [{ ...OFFER, amount: String(Math.round(Number(read[1]) * 1e6)), payTo: read[2], extra: { name: read[3] } }] : [];
  });
  const logs: Record<string, Log[]> = {};
  for (const l of SAMPLE.output) {
    const m = /^(0x[0-9a-f]{40}): (\d+) USDC transfers in over 2\.2 hours, (\d+) at a price above, from (\d+) senders$/.exec(l);
    if (m) logs[m[1]!] = Array.from({ length: Number(m[2]) }, (_, i) => ({ sender: `0x${i % Number(m[4])}`, units: i < Number(m[3]) ? Number(SAMPLE.amount) : 1 }));
  }
  assert.equal(offers.length + Object.keys(logs).length, SAMPLE.output.length);
  assert.equal(run({ offers, logs }).out, SAMPLE.output.join("\n"));
  assert.ok(SAMPLE.output[0]!.startsWith(`Offer 1 (header, scheme 'exact'): ${SAMPLE.amountUsd} USDC on Base to ${SAMPLE.payTo},`));
  assert.equal(Number(SAMPLE.amount) / 1e6, Number(SAMPLE.amountUsd));
  assert.deepEqual(fenced("text"), [SAMPLE.output.join("\n")]);
});

test("402 を読む 1 行: 頁の文字のまま動き、頁の 4 つの値が出る。売り手の文字は逃がされる", () => {
  const command = fenced("bash")[0]!;
  assert.ok(command.startsWith("curl -s --max-time 20 -D - ") && command.includes(`'${SAMPLE.url}'`) && !command.includes("vet402"));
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
  at("They do not show that the seller is safe or that a buyer got an answer.");
  at("no check can promise the next answer.");
  at("A 402 can carry v2 terms in the header and different v1 terms in the body.");
});
