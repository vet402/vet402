import { testMkdtemp, trackMkdtemp } from "./helpers/mkdtemp-track.mjs";
// A real server whose wallet holds too little USDC: it says so before it signs, and the same call pays once USDC was added.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { EVM_PAYEE, URL_A } from "../../sdk/test/_earlier-payment-world.mjs";
import { balanceShortfallSummary } from "../dist/spend-ledger-notes.js";

const SERVER = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const WORLD = pathToFileURL(fileURLToPath(new URL("./helpers/overlap-world.mjs", import.meta.url))).href;
const TOOLS = {
  safe_pay: { url: URL_A, maxUsd: 0.01 },
  find_and_pay: { q: "data", mode: "buy", max_usd: 0.01 },
  pay_if_trusted: { resourceId: "d".repeat(64), resource: URL_A, payee: EVM_PAYEE, amountUsd: 0.01 },
};

async function server(t, keyFrom) {
  const home = testMkdtemp("balance-");
  const client = new Client({ name: "balance", version: "0" });
  t.after(async () => { await client.close(); rmSync(home, { recursive: true, force: true }); });
  mkdirSync(join(home, "wallet"), { mode: 0o700 });
  const key = generatePrivateKey();
  writeFileSync(join(home, "wallet/base.key"), `${key}\n`, { mode: 0o600 });
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: ["--import", `${WORLD}?name=a`, SERVER], cwd: home, stderr: "ignore",
    env: {
      HOME: home, VET402_SPEND_DIR: join(home, "spend"), VET402_SPEND_RULES: "off", VET402_PAYMENT_JOURNAL: "off", VET402_APPROVAL_LINK: "off",
      ...(keyFrom === "file" ? { VET402_WALLET_FILE: join(home, "wallet/base.key") } : { VOUCH_PAYER_PRIVATE_KEY: key }),
    },
  }));
  return {
    address: privateKeyToAccount(key).address,
    holds: (units) => writeFileSync(join(home, "balance"), String(units)),
    payments: () => (existsSync(join(home, "payments.log")) ? readFileSync(join(home, "payments.log"), "utf8").trim().split("\n").length : 0),
    rows: () => (existsSync(join(home, "spend/ledger-v1.json")) ? JSON.parse(readFileSync(join(home, "spend/ledger-v1.json"), "utf8")).rows.length : 0),
    call: async (tool) => JSON.parse((await client.callTool({ name: tool, arguments: TOOLS[tool] })).content[0].text),
  };
}

const codesOf = (out) => [...(out.reason_codes ?? out.refuse_reasons), ...(out.decision_record?.reason_codes ?? [])];

for (const tool of Object.keys(TOOLS)) {
  for (const keyFrom of ["file", "env"]) {
    test(`${tool} with the key from the ${keyFrom}: names what to add, and pays the same call right after`, { timeout: 60_000 }, async (t) => {
      const s = await server(t, keyFrom);
      for (const [units, shown] of [[0, "0.00"], [9_999, "0.009999"]]) {
        s.holds(units);
        const out = await s.call(tool);
        assert.deepEqual([out.payment_state, s.payments(), s.rows()], ["not_paid", 0, 0], JSON.stringify(out));
        assert.ok(codesOf(out).includes("payer_insufficient_balance"), JSON.stringify(out));
        const short = out.balance_shortfall ?? out.decision_record.balance_shortfall;
        assert.deepEqual([short.address, short.network, short.balance_usdc, short.required_usdc], [s.address, "eip155:8453", shown, "0.01"]);
        assert.ok(out.summary.includes(`holds ${shown} USDC on Base (eip155:8453), and this payment needs 0.01 USDC.`), out.summary);
        assert.ok(out.summary.includes(`Wallet address: ${s.address}.`), out.summary);
        assert.ok(out.summary.includes("then call again with the same request. There is no waiting time."), out.summary);
      }
      s.holds(10_000);
      const paid = await s.call(tool);
      assert.deepEqual([paid.payment_state, s.payments()], ["paid", 1], JSON.stringify(paid));
      assert.doesNotMatch(paid.summary, /balance of the wallet/);
    });
  }
  test(`${tool}: a balance that gives no answer does not stop the payment, and the answer says it was not checked`, { timeout: 60_000 }, async (t) => {
    const s = await server(t, "file");
    s.holds("slow");
    const from = performance.now();
    const paid = await s.call(tool);
    assert.deepEqual([paid.payment_state, s.payments()], ["paid", 1], JSON.stringify(paid));
    const took = performance.now() - from;
    assert.ok(took > 2_900 && took < 5_000, `${took}`);
    t.diagnostic(`answered after ${Math.round(took)} ms`);
    assert.match(paid.summary, /The balance of the wallet was not checked before this payment/);
    assert.ok(codesOf(paid).includes("balance_unchecked"));
  });
}

test("the summary names what unfinished payments can still take, and another chain by its id", () => {
  const short = { network: "solana:x", asset: "a", address: "WALLET", balance_usdc: "0.05", held_usdc: "0.04", required_usdc: "0.02" };
  const text = balanceShortfallSummary(short);
  assert.match(text, /holds 0\.05 USDC on solana:x, and .* can still take 0\.04 USDC .* can go through without more USDC\.$/);
  assert.doesNotMatch(balanceShortfallSummary({ ...short, held_usdc: "0.00" }), /still take|without more/);
  // Finished payments do not help when the balance itself is below the price.
  assert.doesNotMatch(balanceShortfallSummary({ ...short, balance_usdc: "0.01" }), /without more/);
});
