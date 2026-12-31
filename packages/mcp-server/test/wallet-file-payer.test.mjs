import { testMkdtemp, trackMkdtemp } from "./helpers/mkdtemp-track.mjs";
// The wallet file as the payer (VET402_WALLET_FILE): the real server over stdio, a throwaway key and a throwaway folder.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { callMcpTool } from "./helpers/call-mcp-tool.mjs";
import { resolveEvmPayer } from "../dist/payer.js";
import { PAYEE, RESOURCE, RESOURCE_ID } from "../../sdk/test/_spend-ledger-pay-harness.mjs";

const root = testMkdtemp("wallet-payer-");
after(() => rmSync(root, { recursive: true, force: true }));
const KEY = generatePrivateKey();
const ADDRESS = privateKeyToAccount(KEY).address;
const OTHER = generatePrivateKey();
let n = 0;

/** What the setup writes: a key file, limits named in the env, and a spend folder. */
function wallet({ rules = { maxPerTxUsd: 0.5, maxPerDayUsd: 2 }, content = `${KEY}\n` } = {}) {
  const home = join(root, `h${++n}`);
  mkdirSync(join(home, "wallet"), { recursive: true, mode: 0o700 });
  const keyFile = join(home, "wallet", "base.key");
  writeFileSync(keyFile, content, { mode: 0o600 });
  const rulesFile = join(home, "spend-rules.json");
  writeFileSync(rulesFile, JSON.stringify({ version: 1, rules }), { mode: 0o600 });
  const spendDir = join(home, "spend");
  return { home, keyFile, rulesFile, spendDir, env: { VET402_WALLET_FILE: keyFile, VET402_SPEND_RULES: rulesFile, VET402_SPEND_DIR: spendDir } };
}
const rowsOf = (w) => (existsSync(join(w.spendDir, "ledger-v1.json")) ? JSON.parse(readFileSync(join(w.spendDir, "ledger-v1.json"), "utf8")).rows : []);
const TOOLS = [
  ["pay_if_trusted", { resourceId: RESOURCE_ID, resource: RESOURCE, payee: PAYEE, amountUsd: 0.06 }, { payFlow: true }],
  ["safe_pay", { url: RESOURCE, maxUsd: 0.06 }, { payFlow: true }],
  ["find_and_pay", { q: "weather", mode: "buy" }, { findPayFlow: true, sellerUsd: 0.06 }],
];
// No approval link: it would ask the public vet402 server. The address is a closed local port in case the switch fails.
const LOCAL_ONLY = { VET402_APPROVAL_LINK: "off", VET402_APPROVAL_MCP_URL: "http://127.0.0.1:9/mcp" };
const call = ([tool, args, opts], env, more = {}) => callMcpTool(tool, args, { ...LOCAL_ONLY, ...env }, { timeoutMs: 60_000, unsetEnv: ["DATABASE_URL"], ...opts, ...more });
const codes = (r) => r.payload.refuse_reasons ?? r.payload.reason_codes;
function noSecret(text, w) {
  for (const secret of [KEY.slice(2), OTHER.slice(2), w.keyFile, w.home]) assert.ok(!text.toLowerCase().includes(secret.toLowerCase()), "a key or a path in the output");
}

test("the wallet file alone gives a quote, with no payment header and no row on the ledger", async () => {
  const w = wallet();
  const r = await call(["find_and_pay", { q: "weather", mode: "quote" }, { findPayFlow: true, sellerUsd: 0.06 }], w.env);
  assert.equal(r.payload.selected?.amount_usd, 0.06);
  assert.deepEqual(codes(r), []);
  assert.equal(r.signCount, 0);
  assert.equal(r.sellerStats.paymentHeaders, 0);
  assert.deepEqual(rowsOf(w), []);
  noSecret(r.text + r.stderr, w);
});

test("each paying tool pays with the wallet of the file, and the payment is on the ledger", async () => {
  for (const tool of TOOLS) {
    const w = wallet();
    const r = await call(tool, w.env);
    assert.equal(r.signCount, 1, tool[0]);
    const header = JSON.parse(Buffer.from(r.capturedPaymentHeader, "base64").toString("utf8"));
    assert.equal(header.payload.authorization.from.toLowerCase(), ADDRESS.toLowerCase(), tool[0]);
    assert.deepEqual(rowsOf(w).map((x) => [x.payer.toLowerCase(), x.amountMicros]), [[ADDRESS.toLowerCase(), "60000"]], tool[0]);
    noSecret(r.text + r.stderr, w);
  }
});

test("the limits of the file stop the payment before a signature", async () => {
  for (const tool of TOOLS) {
    const w = wallet({ rules: { maxPerTxUsd: 0.5, maxPerDayUsd: 0.05 } });
    const r = await call(tool, w.env);
    assert.equal(r.signCount, 0, tool[0]);
    assert.deepEqual(rowsOf(w), [], tool[0]);
    assert.match(JSON.stringify(r.payload), /spend_rule_refused/, tool[0]);
  }
});

test("the limits file is named in the env and was deleted: nothing is signed, before and after a first payment", async () => {
  for (const tool of TOOLS) {
    for (const paidBefore of [false, true]) {
      const w = wallet();
      if (paidBefore) assert.equal((await call(tool, w.env)).signCount, 1);
      const rows = rowsOf(w).length;
      unlinkSync(w.rulesFile);
      const r = await call(tool, w.env);
      assert.equal(r.signCount, 0, tool[0]);
      assert.equal(rowsOf(w).length, rows, tool[0]);
      // find_and_pay stops at its earlier payment for the job first.
      if (!paidBefore) assert.match(JSON.stringify(r.payload), /spend_rules_missing/, tool[0]);
    }
  }
});

const DAMAGE = {
  "mode 644": ["wallet_file_unsafe", (w) => chmodSync(w.keyFile, 0o644)],
  "a link": ["wallet_file_unsafe", (w) => { writeFileSync(join(w.home, "k"), KEY, { mode: 0o600 }); unlinkSync(w.keyFile); symlinkSync(join(w.home, "k"), w.keyFile); }],
  "a folder": ["wallet_file_unsafe", (w) => { unlinkSync(w.keyFile); mkdirSync(w.keyFile, { mode: 0o600 }); }],
  missing: ["wallet_file_missing", (w) => unlinkSync(w.keyFile)],
  empty: ["wallet_file_invalid", (w) => writeFileSync(w.keyFile, "")],
  broken: ["wallet_file_invalid", (w) => writeFileSync(w.keyFile, `${KEY}00\n`)],
  "another address in wallet.json": ["wallet_address_mismatch", (w) =>
    writeFileSync(join(w.home, "wallet", "wallet.json"), JSON.stringify({ version: 1, address: privateKeyToAccount(OTHER).address }))],
};

test("a wallet file that is refused never falls back to the env key, and every tool names the reason", async () => {
  for (const [label, [reason, damage]] of Object.entries(DAMAGE)) {
    const w = wallet();
    damage(w);
    const payer = await resolveEvmPayer({ ...w.env, VOUCH_PAYER_PRIVATE_KEY: KEY });
    assert.equal(payer.signer, null, label);
    assert.equal(payer.problem.reason, reason, label);
    noSecret(JSON.stringify(payer), w);
  }
  for (const tool of [...TOOLS, ["find_and_pay", { q: "weather", mode: "quote" }, { findPayFlow: true, sellerUsd: 0.06 }]]) {
    const w = wallet();
    DAMAGE["mode 644"][1](w);
    const r = await call(tool, { ...w.env, VOUCH_PAYER_PRIVATE_KEY: KEY });
    assert.equal(r.signCount, 0, tool[0]);
    assert.ok(codes(r).includes("wallet_file_unsafe") && !codes(r).includes("payer_not_configured"), `${tool[0]} ${codes(r)}`);
    assert.match(r.payload.summary, /permissions 600 or 400/);
    assert.doesNotMatch(r.payload.summary, /has no payer|need a payer/);
    noSecret(r.text + r.stderr, w);
  }
});

test("the env key next to the wallet file: another wallet is payer_conflict, the same wallet works", async () => {
  for (const tool of TOOLS) {
    const w = wallet();
    const conflict = await call(tool, { ...w.env, VOUCH_PAYER_PRIVATE_KEY: OTHER });
    assert.equal(conflict.signCount, 0, tool[0]);
    assert.ok(codes(conflict).includes("payer_conflict"), tool[0]);
    noSecret(conflict.text + conflict.stderr, w);
    const same = await call(tool, { ...w.env, VOUCH_PAYER_PRIVATE_KEY: `0x${KEY.slice(2).toUpperCase()}` });
    assert.equal(same.signCount, 1, tool[0]);
  }
  const w = wallet();
  assert.equal((await resolveEvmPayer({ ...w.env, VOUCH_PAYER_PRIVATE_KEY: "not a key" })).problem.reason, "payer_conflict");
  assert.equal((await resolveEvmPayer({ ...w.env, VOUCH_PAYER_PRIVATE_KEY: " " })).signer.address, ADDRESS);
});

test("without VET402_WALLET_FILE the env key decides alone, as before", async () => {
  for (const [key, address] of [[KEY, ADDRESS], [undefined, undefined], ["", undefined], [` ${KEY}`, undefined], [KEY.slice(2), undefined], [`0x${"00".repeat(32)}`, undefined]]) {
    for (const file of [undefined, "", "  "]) {
      const payer = await resolveEvmPayer({ VOUCH_PAYER_PRIVATE_KEY: key, VET402_WALLET_FILE: file });
      assert.equal(payer.signer?.address, address);
      assert.equal(payer.problem, null);
    }
  }
});

test("a wallet file in the default place that the env does not name is not used", async () => {
  const w = wallet();
  mkdirSync(join(w.home, ".vet402"), { mode: 0o700 });
  mkdirSync(join(w.home, ".vet402", "wallet"), { mode: 0o700 });
  writeFileSync(join(w.home, ".vet402", "wallet", "base.key"), `${KEY}\n`, { mode: 0o600 });
  const { VET402_WALLET_FILE: _file, ...env } = w.env;
  const r = await call(TOOLS[1], { ...env, HOME: w.home });
  assert.equal(r.signCount, 0);
  assert.deepEqual(codes(r), ["payer_not_configured"]);
  assert.match(r.payload.summary, /^This server has no payer\. Set VOUCH_PAYER_PRIVATE_KEY/);
});

// ---------------- wallet_status ----------------

function rpcServer(balance = 3_420_000n) {
  const seen = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const { id, method } = JSON.parse(body);
    seen.push(method);
    res.end(JSON.stringify({ jsonrpc: "2.0", id, result: method === "eth_chainId" ? "0x2105" : `0x${balance.toString(16).padStart(64, "0")}` }));
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ url: `http://127.0.0.1:${server.address().port}`, seen, close: () => server.close() })));
}

/** The official client: it checks structuredContent against outputSchema and throws when they differ. */
async function statusOverMcp(env, home) {
  const client = new Client({ name: "t", version: "0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [new URL("../dist/index.js", import.meta.url).pathname],
    env: { HOME: home, VET402_TEST_SPEND_RULES_HOME: join(home, "none"), VET402_PAYMENT_JOURNAL: "off", ...LOCAL_ONLY, ...env },
    stderr: "pipe",
  });
  let stderr = "";
  transport.stderr.on("data", (d) => { stderr += d; });
  await client.connect(transport);
  try {
    const { tools } = await client.listTools();
    const result = await client.callTool({ name: "wallet_status", arguments: {} });
    return { tool: tools.find((t) => t.name === "wallet_status"), result, all: JSON.stringify(result) + stderr };
  } finally {
    await client.close();
  }
}

test("wallet_status: the figures, the schema, and nothing written", async () => {
  const rpc = await rpcServer();
  try {
    const w = wallet();
    const { tool, result, all } = await statusOverMcp({ ...w.env, VET402_PAYMENT_RPC_URL: rpc.url }, w.home);
    for (const schema of [tool.inputSchema, tool.outputSchema]) {
      assert.equal(schema.type, "object");
      for (const word of ["anyOf", "oneOf", "allOf"]) assert.equal(schema[word], undefined);
    }
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.deepEqual(result.structuredContent, {
      payer_ready: true, reason: null, how_to_fix: null,
      address: ADDRESS,
      rails: [{ network: "eip155:8453", asset: "USDC", address: ADDRESS, balance: "3.42", balance_error: null }],
      limits: { per_payment_usd: "0.50", per_24h_usd: "2.00" },
      allowed_sellers: null,
      used_24h_usd: "0.00", can_spend_usd: "2.00",
      unconfirmed: { count: 0, usd: "0.00", protect_count: 0, older_than_24h_usd: "0.00" },
      problems: [], notes: [],
    });
    assert.deepEqual(Object.keys(tool.outputSchema.properties).sort(), Object.keys(result.structuredContent).sort());
    assert.match(result.content[0].text, /^Can spend   \$2\.00 now, up to \$0\.50 per payment$/m);
    assert.deepEqual([...rpc.seen].sort(), ["eth_call", "eth_chainId"]);
    assert.equal(existsSync(w.spendDir), false, "the spend folder is not created");
    noSecret(all, w);
  } finally {
    rpc.close();
  }
});

test("wallet_status without a usable wallet says why and what to do, and reads no chain", async () => {
  const rpc = await rpcServer();
  try {
    const w = wallet();
    const bad = wallet({ content: "junk" });
    for (const [env, reason, fix] of [
      [{}, "payer_not_configured", /cd ~ && npx -y vet402@latest setup/],
      [{ VOUCH_PAYER_PRIVATE_KEY: "0x12" }, "payer_not_configured", /VOUCH_PAYER_PRIVATE_KEY is set/],
      [{ VET402_WALLET_FILE: bad.keyFile }, "wallet_file_invalid", /run: cd ~ && npx -y vet402@latest wallet restore/],
      [{ ...w.env, VOUCH_PAYER_PRIVATE_KEY: OTHER }, "payer_conflict", /Remove one of the two/],
    ]) {
      const { result, all } = await statusOverMcp({ ...env, VET402_PAYMENT_RPC_URL: rpc.url }, w.home);
      const s = result.structuredContent;
      assert.deepEqual([s.payer_ready, s.reason, s.address, s.can_spend_usd, s.rails], [false, reason, null, null, []]);
      assert.match(s.how_to_fix, fix);
      assert.ok(result.content[0].text.startsWith(`This server cannot pay now (${reason}).`));
      assert.notEqual(result.isError, true);
      noSecret(all, w);
      noSecret(all, bad);
    }
    assert.deepEqual(rpc.seen, []);
  } finally {
    rpc.close();
  }
});

test("wallet_status and the paying tools agree on settings that stop every payment", async () => {
  const rpc = await rpcServer();
  try {
    const cases = [
      ["rules deleted", (w) => unlinkSync(w.rulesFile), {}, "spend_rules_missing"],
      ["rules broken", (w) => writeFileSync(w.rulesFile, "{"), {}, "spend_rules_unreadable"],
      ["ledger off", () => {}, { VET402_SPEND_DIR: "off" }, "spend_ledger_unreadable"],
      ["ledger broken", (w) => { mkdirSync(w.spendDir); writeFileSync(join(w.spendDir, "ledger-v1.json"), "{"); }, {}, "spend_ledger_unreadable"],
      ["a lock of another computer", (w) => { mkdirSync(w.spendDir, { mode: 0o700 }); writeFileSync(join(w.spendDir, "ledger.lock"), JSON.stringify({ pid: 1, hostname: "another-computer", token: "t" }), { mode: 0o600 }); }, {}, "spend_ledger_busy"],
      ["rules set to a wrong word", () => {}, { VET402_SPEND_RULES: "false" }, "spend_rules_unreadable"],
    ];
    for (const [label, damage, extra, reason] of cases) {
      const w = wallet();
      damage(w);
      const { result } = await statusOverMcp({ ...w.env, ...extra, VET402_PAYMENT_RPC_URL: rpc.url }, w.home);
      const s = result.structuredContent;
      assert.deepEqual([s.payer_ready, s.reason, s.can_spend_usd], [false, reason, null], label);
      assert.equal(s.address, ADDRESS, label);
      const paid = await call(TOOLS[1], { ...w.env, ...extra });
      assert.equal(paid.signCount, 0, label);
      assert.ok(codes(paid).includes(reason), `${label}: ${codes(paid)}`);
    }
    // Limits that can be read and stop every payment. The figures stay.
    for (const [rules, reason] of [
      [{ maxPerTxUsd: 0.5, maxPerDayUsd: 2, expiresAt: "2020-01-01T00:00:00Z" }, "spend_rules_expired"],
      [{ maxPerTxUsd: 0, maxPerDayUsd: 2 }, "spend_rules_zero"],
      [{ maxPerTxUsd: 0.5, maxPerDayUsd: 0 }, "spend_rules_zero"],
    ]) {
      const w = wallet({ rules });
      const { result } = await statusOverMcp({ ...w.env, VET402_PAYMENT_RPC_URL: rpc.url }, w.home);
      assert.deepEqual([result.structuredContent.payer_ready, result.structuredContent.reason, result.structuredContent.can_spend_usd], [false, reason, "0.00"]);
      assert.equal((await call(TOOLS[1], w.env)).signCount, 0, reason);
    }
    // The lower of the two limits per payment is shown, also when it is the one in the env.
    for (const [env, shown] of [["0.2", "0.20"], ["5", "0.50"], ["x", "0.50"]]) {
      const w = wallet();
      const { result } = await statusOverMcp({ ...w.env, VOUCH_MAX_PER_TX_USD: env, VET402_PAYMENT_RPC_URL: rpc.url }, w.home);
      assert.equal(result.structuredContent.limits.per_payment_usd, shown);
    }
    // No limits at all is a setting that pays, so the status says that the wallet is ready and that no limit is set.
    const w = wallet();
    const { result } = await statusOverMcp({ VET402_WALLET_FILE: w.keyFile, VET402_SPEND_DIR: w.spendDir, VET402_PAYMENT_RPC_URL: rpc.url }, w.home);
    assert.deepEqual([result.structuredContent.payer_ready, result.structuredContent.can_spend_usd, result.structuredContent.problems], [true, null, ["spend_rules_not_set"]]);
    assert.match(result.content[0].text, /No 24-hour limit is set\./);
  } finally {
    rpc.close();
  }
});
