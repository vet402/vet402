import { testMkdtemp, trackMkdtemp } from "./helpers/mkdtemp-track.mjs";
// Two servers that share one spend folder, as two apps on one computer do: one request at the same time is one purchase.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { generatePrivateKey } from "viem/accounts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { EVM_PAYEE, URL_A } from "../../sdk/test/_earlier-payment-world.mjs";

const SERVER = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const WORLD = pathToFileURL(fileURLToPath(new URL("./helpers/overlap-world.mjs", import.meta.url))).href;
const TOOLS = {
  safe_pay: () => ({ url: URL_A, maxUsd: 0.01 }),
  // A job is bought once a day, so each round asks for another one. All of them end at the same URL.
  find_and_pay: (round) => ({ q: `data ${round}`, mode: "buy", max_usd: 0.01 }),
  pay_if_trusted: () => ({ resourceId: "d".repeat(64), resource: URL_A, payee: EVM_PAYEE, amountUsd: 0.01 }),
};

async function twoServers(t, slow) {
  const home = testMkdtemp("overlap-");
  const clients = [];
  t.after(async () => {
    await Promise.all(clients.map((c) => c.close()));
    rmSync(home, { recursive: true, force: true });
  });
  mkdirSync(join(home, "wallet"), { mode: 0o700 });
  const keyFile = join(home, "wallet", "base.key");
  writeFileSync(keyFile, `${generatePrivateKey()}\n`, { mode: 0o600 });
  const connect = async (name) => {
    const client = new Client({ name: "overlap", version: "0" });
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: ["--import", `${WORLD}?name=${name}&slow=${slow ? 1 : 0}`, SERVER], cwd: home, stderr: "ignore",
      env: {
        HOME: home, VET402_WALLET_FILE: keyFile,
        VET402_SPEND_DIR: join(home, "spend"), VET402_SPEND_RULES: "off", VET402_PAYMENT_JOURNAL: "off", VET402_APPROVAL_LINK: "off",
        VOUCH_SESSION_MAX_USD: "50",
      },
    }));
    clients.push(client);
    return async (tool, round) => JSON.parse((await client.callTool({ name: tool, arguments: TOOLS[tool](round) })).content[0].text);
  };
  const [a, b] = await Promise.all(["a", "b"].map(connect));
  /** The first server has noted that its answer arrived. */
  const noted = async () => {
    const pending = () => JSON.parse(readFileSync(join(home, "spend", "ledger-v1.json"), "utf8")).rows.some((r) => r.answerPending === true);
    while (pending()) await wait(5);
  };
  return { a, b, home, noted, payments: () => (existsSync(join(home, "payments.log")) ? readFileSync(join(home, "payments.log"), "utf8").trim().split("\n") : []) };
}

// find_and_pay stops on its own job too, so it is also held against a payment of another tool for the same URL.
for (const [tool, other] of [...Object.keys(TOOLS).map((name) => [name, name]), ["find_and_pay", "safe_pay"]]) {
  test(`${tool}: a call that started before the other server paid with ${other} signs nothing, 5 times out of 5`, { timeout: 120_000 }, async (t) => {
    const { a, b, home, payments } = await twoServers(t, false);
    for (let round = 0; round < 5; round += 1) {
      writeFileSync(join(home, "hold-b"), "");
      const second = b(tool, round);
      while (!existsSync(join(home, "held-b"))) await wait(5);
      const first = await a(other, round);
      rmSync(join(home, "held-b"));
      rmSync(join(home, "hold-b"));
      const late = await second;
      assert.equal(first.payment_state, "paid", JSON.stringify(first));
      assert.equal(payments().length, round + 1, JSON.stringify(late));
      assert.equal(late.payment_state, "paid", JSON.stringify(late));
      assert.ok((late.reason_codes ?? late.refuse_reasons).includes("previous_payment_settled"), JSON.stringify(late));
    }
  });
}

for (const tool of Object.keys(TOOLS)) {
  test(`${tool}: two servers called together pay once, 20 times out of 20`, { timeout: 120_000 }, async (t) => {
    const { a, b, payments } = await twoServers(t, true);
    for (let round = 0; round < 20; round += 1) {
      const both = await Promise.all([a(tool, round), b(tool, round)]);
      assert.equal(payments().length, round + 1, JSON.stringify(both));
    }
  });
}

test("a call after the answer buys again, on the same server at once and on the other server", { timeout: 120_000 }, async (t) => {
  const { a, b, payments, noted } = await twoServers(t, false);
  for (const tool of ["safe_pay", "pay_if_trusted"]) {
    await a(tool);
    await a(tool);
    await noted();
    await b(tool);
    await noted();
  }
  assert.deepEqual(payments(), ["a", "a", "b", "a", "a", "b"]);
});
