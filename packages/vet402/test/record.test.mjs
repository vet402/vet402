// npx vet402 record. The receipt and the journal come from a real safePay call against a fake shop and a fake chain.
// No network beyond 127.0.0.1, no money.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { privateKeyToAccount } from "viem/accounts";
import { AUTHORIZATION_USED_TOPIC, createFilePaymentJournal, safePay } from "@vet402/sdk";
import { ERC20_TRANSFER_TOPIC } from "../../sdk/dist/pay-or-refuse.js";
import { payToOf, USDC, world } from "../../sdk/test/_safe-pay-harness.mjs";
import { boundedRpc, defaultHtmlName, parseRecordArgv, RECORD_USAGE, rpcUrlAllowed, runRecord } from "../dist/record.js";
import { main } from "../dist/cli.js";

const SHOP_URL = "https://shop.example/v1/q";
const SHOP = payToOf(0);
const ACCOUNT = privateKeyToAccount(`0x${"7".repeat(64)}`);
const SECRET = "SECRETRPCTOKEN";
const MB = 1_048_576;
const hex = (n) => `0x${BigInt(n).toString(16)}`;
const word = (v) => `0x${BigInt(v).toString(16).padStart(64, "0")}`;

let root;
let receipt;
let journalDir;
let nonce;
before(async () => {
  root = mkdtempSync(join(tmpdir(), "vet402-record-"));
  journalDir = join(root, "payments");
  const w = world({ [SHOP_URL]: { verdict: "ALLOW", amount: "10000", payTo: SHOP, hash: "f".repeat(64) } });
  const paid = await safePay(SHOP_URL, undefined, { account: ACCOUNT, fetch: w.fetchImpl, idempotencyKey: "job-1", paymentJournal: createFilePaymentJournal(journalDir) });
  assert.equal(paid.status, "paid");
  receipt = paid.receipt;
  const records = await createFilePaymentJournal(journalDir).list();
  assert.equal(records.length, 1, "a named payment stays in the journal after delivery");
  nonce = records[0].nonce;
});
after(() => rmSync(root, { recursive: true, force: true }));

const sink = () => {
  const s = { text: "", write: (t) => void (s.text += t) };
  return s;
};
let n = 0;
/** Runs the command in a new empty folder. */
async function run(args, { body = receipt, journal = journalDir, rpcMs, fetch } = {}) {
  const cwd = join(root, `run-${(n += 1)}`);
  mkdirSync(cwd);
  writeFileSync(join(cwd, "receipt.json"), typeof body === "string" ? body : JSON.stringify(body));
  const out = sink();
  const err = sink();
  const code = await runRecord(["receipt.json", "--journal", journal, ...args], out, err, { cwd, rpcMs, fetch });
  return { code, out: out.text, err: err.text, cwd, files: readdirSync(cwd).filter((f) => f !== "receipt.json") };
}

const log = (topics, data, index, tx = receipt.message.txHash, block = 100) => ({ address: USDC, topics, data, logIndex: hex(index), blockNumber: hex(block), transactionHash: tx });
const moved = (from, to, amount, ...rest) => log([ERC20_TRANSFER_TOPIC, word(from), word(to)], word(amount), ...rest);
function chain({ amount = 10_000, back = [], chainId = 8453 } = {}) {
  const at = Math.floor(Date.now() / 1000);
  return (method, params) => {
    if (method === "eth_chainId") return hex(chainId);
    if (method === "eth_blockNumber") return hex(120);
    if (method === "eth_getLogs") return back;
    if (method === "eth_getBlockByNumber") return params[0] === "finalized" ? { number: hex(118) } : { timestamp: hex(at) };
    return { status: "0x1", logs: [log([AUTHORIZATION_USED_TOPIC, word(ACCOUNT.address), nonce], "0x", 4), moved(ACCOUNT.address, SHOP, amount, 5)] };
  };
}
async function rpcServer(answer, run) {
  const seen = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    const row = JSON.parse(body);
    seen.push(row.method);
    const result = answer(row.method, row.params, res);
    if (result !== undefined) res.end(JSON.stringify({ jsonrpc: "2.0", id: row.id, result }));
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  try {
    return await run(`http://127.0.0.1:${server.address().port}/v3/${SECRET}`, seen);
  } finally {
    server.closeAllConnections();
    await new Promise((ok) => server.close(ok));
  }
}
const state = (dir) => readdirSync(dir).sort().map((f) => [f, createHash("sha256").update(readFileSync(join(dir, f))).digest("hex"), statSync(join(dir, f)).mtimeMs]);

test("a real safePay payment and the chain become one page", () => rpcServer(chain(), async (url, seen) => {
  const kept = state(journalDir);
  const r = await run(["--rpc", url]);
  assert.equal(r.code, 0, r.err);
  const name = defaultHtmlName(receipt.message.txHash);
  assert.match(name, /^purchase-[0-9a-f]{10}\.html$/);
  assert.deepEqual(r.files, [name]);
  assert.match(r.out, /^Paid, and the shop answered with success\.\nPaid: 10000 smallest units of the token\n/);
  assert.ok(r.out.endsWith(`${join(r.cwd, name)}\n`));
  assert.equal(statSync(join(r.cwd, name)).mode & 0o777, 0o600);
  const html = readFileSync(join(r.cwd, name), "utf8");
  assert.match(html, /Paid, and the shop answered with success/);
  for (const text of [r.out, r.err, html]) assert.ok(!text.includes(SECRET));
  assert.deepEqual(state(journalDir), kept, "the journal is only read");
  assert.ok(seen.length > 0 && seen.every((m) => ["eth_chainId", "eth_blockNumber", "eth_getBlockByNumber", "eth_getTransactionReceipt", "eth_getLogs"].includes(m)));
}));

test("a refund on the chain is on the page", () => {
  const back = [moved(SHOP, ACCOUNT.address, 10_000, 3, `0x${"c".repeat(64)}`, 110)];
  return rpcServer(chain({ back }), async (url) => {
    const r = await run(["--rpc", url, "--json"]);
    assert.equal(r.code, 0, r.err);
    const answer = JSON.parse(r.out);
    assert.equal(answer.sheet.outcome, "refunded");
    assert.ok(answer.notes.includes("refund_matched_by_address"));
  });
});

test("--json writes a file only when --out names one", async () => {
  const quiet = await run(["--json"]);
  assert.deepEqual(quiet.files, []);
  assert.ok(!("html" in JSON.parse(quiet.out)));
  const named = await run(["--json", "--out", "p.html"]);
  assert.deepEqual(named.files, ["p.html"]);
  assert.equal(JSON.parse(named.out).html, join(named.cwd, "p.html"));
});

test("without --rpc it says that the chain was not read, and exits 2", async () => {
  let asked = 0;
  const r = await run([], { fetch: async () => void (asked += 1) });
  assert.equal(r.code, 2);
  assert.equal(asked, 0);
  assert.match(r.out, /These records do not prove a payment\.[\s\S]*The payment was not looked up on the chain\./);
});

test("another amount on the chain contradicts the receipt", () => rpcServer(chain({ amount: 9_999 }), async (url) => {
  const r = await run(["--rpc", url]);
  assert.equal(r.code, 1, r.out + r.err);
}));

test("a chain that cannot be read proves nothing and its URL is never shown", async () => {
  const cases = {
    "another chain": chain({ chainId: 42220 }),
    "HTTP error": (_m, _p, res) => void res.writeHead(500).end('{"result":"0x2105"}'),
    "a redirect": (_m, _p, res) => void res.writeHead(307, { location: "/elsewhere" }).end(),
    "a cut connection": (_m, _p, res) => void res.destroy(),
    "no answer": () => undefined,
    "a body that never ends": (_m, _p, res) => void res.write('{"result":'),
    "not JSON": (_m, _p, res) => void res.end("<html>"),
    "a JSON-RPC error": (_m, _p, res) => void res.end(JSON.stringify({ error: { message: SECRET }, result: "0x2105" })),
    "over 10 MB": (_m, _p, res) => void res.end(`{"result":"0x2105"${" ".repeat(10 * MB)}}`),
  };
  for (const [name, answer] of Object.entries(cases)) {
    await rpcServer(answer, async (url, seen) => {
      const r = await run(["--rpc", url, "--out", "p.html"], { rpcMs: { callMs: 300 } });
      assert.equal(r.code, 2, `${name}: ${r.err}`);
      assert.match(r.out, /could not be read, so nothing is known about the payment/, name);
      for (const text of [r.out, r.err, readFileSync(join(r.cwd, "p.html"), "utf8")]) assert.ok(!text.includes(SECRET), name);
      assert.equal(seen.length, 1, name);
    });
  }
});

test("all calls together have one time limit", () => rpcServer(() => "0x1", async (url, seen) => {
  const call = boundedRpc(fetch, url, { totalMs: 0 });
  await assert.rejects(call("eth_chainId", []), /rpc_out_of_time/);
  assert.equal(seen.length, 0);
}));

test("a method that could send a transaction never leaves", () => rpcServer(() => "0x1", async (url, seen) => {
  await assert.rejects(boundedRpc(fetch, url)("eth_sendRawTransaction", ["0x"]), /rpc_method_forbidden/);
  assert.equal(seen.length, 0);
  assert.equal(await boundedRpc(fetch, url)("eth_blockNumber", []), "0x1");
}));

test("a receipt that cannot be used stops with exit 3 and no file", async () => {
  const message = receipt.message;
  const cases = [
    ["{", /could not be read/], ["null", /could not be read/], ["[]", /could not be read/], ['{"version":1}', /could not be read/],
    [{ ...receipt, message: { ...message, txHash: null } }, /could not be read/],
    [`${JSON.stringify(receipt)}${" ".repeat(MB)}`, /larger than 1 MB/],
    [{ ...receipt, message: { ...message, amount: "9999" } }, /no journal record/],
    [{ ...receipt, message: { ...message, resource: `${SHOP_URL}?a=1` } }, /no journal record/],
    [{ ...receipt, message: { ...message, network: "eip155:42220" } }, /no journal record/],
    [{ ...receipt, message: { ...message, payer: SHOP } }, /no journal record/],
    [{ ...receipt, message: { ...message, txHash: `0x${"d".repeat(64)}` } }, /no journal record/],
    [{ ...receipt, message: { ...message, responseStatus: 500 } }, /receipt_not_valid/],
    [{ ...receipt, signature: null }, /receipt_not_valid/],
  ];
  for (const [body, why] of cases) {
    const r = await run([], { body });
    assert.equal(r.code, 3);
    assert.match(r.err, why);
    assert.deepEqual([r.out, r.files], ["", []]);
  }
});

test("a receipt path that is a pipe is not opened", async () => {
  execFileSync("mkfifo", [join(root, "pipe")]);
  const err = sink();
  assert.equal(await runRecord([join(root, "pipe"), "--journal", journalDir], sink(), err), 3);
  assert.match(err.text, /could not be read/);
});

test("the journal: one payment under two keys is one, two payments are not", async () => {
  const [record] = await createFilePaymentJournal(journalDir).list();
  const twice = createFilePaymentJournal(join(root, "twice"));
  await twice.put("job-1", record);
  await twice.put("job-2", record);
  assert.equal((await run([], { journal: join(root, "twice") })).code, 2);
  await twice.put("job-3", { ...record, nonce: `0x${"1".repeat(64)}` });
  const two = await run([], { journal: join(root, "twice") });
  assert.equal(two.code, 3);
  assert.match(two.err, /more than one payment/);

  mkdirSync(join(root, "empty"));
  assert.match((await run([], { journal: join(root, "empty") })).err, /no journal record/);
  const missing = await run([], { journal: join(root, "missing") });
  assert.match(missing.err, /journal folder could not be read/);
  assert.ok(!existsSync(join(root, "missing")));
});

test("a delivered payment without an idempotencyKey is not in the journal, and the message says so", async () => {
  const dir = join(root, "unnamed");
  const w = world({ [SHOP_URL]: { verdict: "ALLOW", amount: "10000", payTo: SHOP, hash: "e".repeat(64) } });
  const paid = await safePay(SHOP_URL, undefined, { account: ACCOUNT, fetch: w.fetchImpl, paymentJournal: createFilePaymentJournal(dir) });
  assert.equal(paid.status, "paid");
  mkdirSync(dir, { recursive: true });
  let asked = 0;
  const r = await run(["--rpc", `https://rpc.example/${SECRET}`], { body: paid.receipt, journal: dir, fetch: async () => ((asked += 1), new Response("{}")) });
  assert.deepEqual([r.code, r.out, r.files, asked], [3, "", [], 0]);
  assert.match(r.err, /no journal record.*without an idempotencyKey is removed from the journal when it is delivered/);
  assert.ok(!r.err.includes(SECRET));
});

test("the body of an HTTP error is closed unread", async () => {
  let closed = false;
  const body = new ReadableStream({ pull: () => new Promise(() => {}), cancel: () => void (closed = true) });
  const rpc = boundedRpc(async () => new Response(body, { status: 500 }), "https://rpc.example/");
  await assert.rejects(rpc("eth_chainId", []), /^Error: rpc_unreadable$/);
  assert.equal(closed, true);
});

test("an output file that is there, or a link, is left as it is", async () => {
  const taken = join(root, "taken.html");
  writeFileSync(taken, "old");
  const link = join(root, "link.html");
  symlinkSync(join(root, "nowhere.html"), link);
  let asked = 0;
  for (const path of [taken, link]) {
    const r = await run(["--out", path, "--rpc", "https://rpc.example"], { fetch: async () => void (asked += 1) });
    assert.equal(r.code, 3);
    assert.match(r.err, /already there/);
  }
  assert.equal(asked, 0, "it stops before the chain is read");
  assert.equal(readFileSync(taken, "utf8"), "old");
  assert.ok(!existsSync(join(root, "nowhere.html")));
  assert.match((await run(["--out", "no-folder/p.html"])).err, /could not be written/);
});

test("an output file that appears while the chain is read is kept", async () => {
  const late = join(root, "late.html");
  const read = chain();
  await rpcServer((m, p) => {
    writeFileSync(late, "old");
    return read(m, p);
  }, async (url) => {
    const r = await run(["--rpc", url, "--out", late]);
    assert.equal(r.code, 3);
    assert.match(r.err, /already there/);
  });
  assert.equal(readFileSync(late, "utf8"), "old");
  assert.deepEqual(readdirSync(root).filter((f) => f.endsWith(".tmp")), []);
});

test("arguments: anything outside the usage line stops", async () => {
  for (const argv of [[], ["r.json"], ["--journal", "j"], ["r.json", "--journal"], ["r.json", "--journal", "--json"], ["r.json", "--journal", "j", "--rpc"],
    ["r.json", "--journal", "j", "--out"], ["r.json", "--journal", "j", "--rpc", ""], ["r.json", "x.json", "--journal", "j"], ["r.json", "--journal", "j", "--journal", "k"], ["r.json", "--journal", "j", "--key", "x"]]) {
    assert.equal(parseRecordArgv(argv), null, argv.join(" "));
  }
  const err = sink();
  assert.equal(await runRecord(["r.json"], sink(), err), 3);
  assert.equal(err.text, `${RECORD_USAGE}\n`);
  for (const url of ["https://rpc.example/k", "http://127.0.0.1:8545", "http://localhost:8545"]) assert.ok(rpcUrlAllowed(url), url);
  for (const url of ["http://rpc.example", "ftp://127.0.0.1", "file:///etc/hosts", "http://127.0.0.1.example", "x"]) {
    assert.ok(!rpcUrlAllowed(url), url);
    const r = await run(["--rpc", url]);
    assert.equal(r.code, 3);
    assert.ok(!r.err.includes(url.slice(5)) || url === "x");
  }
});

test("the command line runs it, names it in the usage, and loads it for this command alone", async () => {
  const cwd = join(root, "cli");
  mkdirSync(cwd);
  writeFileSync(join(cwd, "r.json"), JSON.stringify(receipt));
  const out = sink();
  assert.equal(await main(["record", join(cwd, "r.json"), "--journal", journalDir, "--json"], out, sink()), 2);
  assert.equal(JSON.parse(out.text).sheet.outcome, "not_proven");
  const err = sink();
  await main(["nothing"], sink(), err);
  assert.ok(err.text.includes(RECORD_USAGE));
  assert.doesNotMatch(readFileSync(new URL("../dist/cli.js", import.meta.url), "utf8"), /^import[^\n]*record\.js/m);
});
