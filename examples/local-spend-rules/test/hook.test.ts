import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, chmodSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { x402Client } from "@x402/fetch";
import { getAddress } from "viem";
import { spendLedgerRequestKey, ledgerTestnetForNetwork } from "@vet402/sdk";
import { canonicalPayTo, canonicalResourceUrl } from "../src/usdc-payment.ts";
import { parseSpendRulesFileJson } from "../src/load-spend-rules-file.ts";
import { withSpendRules, probeSpendRules, createSpendRulesServices } from "../src/hook.ts";
import {
  clientWithFakeScheme,
  makePaymentRequired,
  tempSpendHome,
  writeRules,
  uniquePaymentRequired,
  PAY_TO,
  PAYER,
  NETWORK,
  RESOURCE_URL,
} from "./helpers.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));

const BASE_RULES = { maxPerDayUsd: 1, maxPerTxUsd: 0.5, maxCountPerHour: 100 };

test("payment within rules signs", async () => {
  const home = tempSpendHome();
  try {
    writeRules(home.rulesFile, { ...BASE_RULES, maxPerTxUsd: 1 });
    const { client, signed } = clientWithFakeScheme();
    withSpendRules(client, { rulesFile: home.rulesFile, historyDir: home.historyDir, payer: PAYER });
    await client.createPaymentPayload(makePaymentRequired({ amount: "10000" }));
    assert.deepEqual(signed, ["signed"]);
  } finally {
    home.cleanup();
  }
});

test("max_per_tx blocks before signing", async () => {
  const home = tempSpendHome();
  try {
    writeRules(home.rulesFile, { maxPerDayUsd: 1, maxPerTxUsd: 0.05 });
    const { client, signed } = clientWithFakeScheme();
    withSpendRules(client, { rulesFile: home.rulesFile, historyDir: home.historyDir, payer: PAYER });
    await assert.rejects(client.createPaymentPayload(uniquePaymentRequired({ amount: "100000" })), /max_per_tx/);
    assert.deepEqual(signed, []);
  } finally {
    home.cleanup();
  }
});

test("deny_pay_to blocks before signing", async () => {
  const home = tempSpendHome();
  try {
    writeRules(home.rulesFile, { ...BASE_RULES, denyPayTo: [PAY_TO] });
    const { client, signed } = clientWithFakeScheme();
    withSpendRules(client, { rulesFile: home.rulesFile, historyDir: home.historyDir, payer: PAYER });
    await assert.rejects(client.createPaymentPayload(makePaymentRequired()), /deny_pay_to/);
    assert.deepEqual(signed, []);
  } finally {
    home.cleanup();
  }
});

test("host_max_per_day blocks before signing", async () => {
  const home = tempSpendHome();
  try {
    writeRules(home.rulesFile, {
      maxPerDayUsd: 1,
      maxPerTxUsd: 0.1,
      perHost: { "seller.example": { maxPerDayUsd: 0.01 } },
    });
    const { client, signed } = clientWithFakeScheme();
    withSpendRules(client, { rulesFile: home.rulesFile, historyDir: home.historyDir, payer: PAYER });
    await assert.rejects(client.createPaymentPayload(uniquePaymentRequired({ amount: "11000" })), /host_max_per_day/);
    assert.deepEqual(signed, []);
  } finally {
    home.cleanup();
  }
});

test("trailing dot host matches perHost cap", async () => {
  const home = tempSpendHome();
  try {
    writeRules(home.rulesFile, {
      maxPerDayUsd: 5,
      maxPerTxUsd: 1,
      perHost: { "seller.example": { maxPerDayUsd: 0.01 } },
    });
    const { client, signed } = clientWithFakeScheme();
    withSpendRules(client, { rulesFile: home.rulesFile, historyDir: home.historyDir, payer: PAYER });
    await assert.rejects(
      client.createPaymentPayload(
        makePaymentRequired({ resourceUrl: "https://seller.example./api", amount: "1000000" }),
      ),
      /host_max_per_day/,
    );
    assert.deepEqual(signed, []);
  } finally {
    home.cleanup();
  }
});

test("deny_pay_to matches checksum payTo on 402", async () => {
  const home = tempSpendHome();
  try {
    const lower = "0x5aaeb6053f3e94c9b9a09f33669435ceafa6beb2";
    writeRules(home.rulesFile, { ...BASE_RULES, denyPayTo: [lower] });
    const checksummed = getAddress(lower);
    assert.notEqual(checksummed, lower);
    const { client, signed } = clientWithFakeScheme();
    withSpendRules(client, { rulesFile: home.rulesFile, historyDir: home.historyDir, payer: PAYER });
    await assert.rejects(client.createPaymentPayload(makePaymentRequired({ payTo: checksummed })), /deny_pay_to/);
    assert.deepEqual(signed, []);
  } finally {
    home.cleanup();
  }
});

test("checksum denyPayTo in rules file blocks before signing", async () => {
  const home = tempSpendHome();
  try {
    const checksummed = getAddress("0x5aaeb6053f3e94c9b9a09f33669435ceafa6beb2");
    assert.notEqual(checksummed, checksummed.toLowerCase());
    writeRules(home.rulesFile, { ...BASE_RULES, denyPayTo: [checksummed] });
    const { client, signed } = clientWithFakeScheme();
    withSpendRules(client, { rulesFile: home.rulesFile, historyDir: home.historyDir, payer: PAYER });
    await assert.rejects(client.createPaymentPayload(makePaymentRequired()), /spend rules file invalid/);
    assert.deepEqual(signed, []);
  } finally {
    home.cleanup();
  }
});

test("rules_expired blocks before signing", async () => {
  const home = tempSpendHome();
  try {
    writeRules(home.rulesFile, { ...BASE_RULES, expiresAt: "2020-01-01T00:00:00.000Z" });
    const { client, signed } = clientWithFakeScheme();
    withSpendRules(client, { rulesFile: home.rulesFile, historyDir: home.historyDir, payer: PAYER });
    await assert.rejects(client.createPaymentPayload(makePaymentRequired()), /rules_expired/);
    assert.deepEqual(signed, []);
  } finally {
    home.cleanup();
  }
});

test("max_per_day blocks before signing", async () => {
  const home = tempSpendHome();
  try {
    writeRules(home.rulesFile, { maxPerDayUsd: 0.015, maxPerTxUsd: 0.01 });
    const { client, signed } = clientWithFakeScheme();
    withSpendRules(client, { rulesFile: home.rulesFile, historyDir: home.historyDir, payer: PAYER });
    const sameUrl = makePaymentRequired({ amount: "10000" });
    await client.createPaymentPayload(sameUrl);
    assert.deepEqual(signed, ["signed"]);
    signed.length = 0;
    await assert.rejects(client.createPaymentPayload(sameUrl), /max_per_day/);
    assert.deepEqual(signed, []);
  } finally {
    home.cleanup();
  }
});

test("max_count_per_hour blocks before signing", async () => {
  const home = tempSpendHome();
  try {
    writeRules(home.rulesFile, { maxPerDayUsd: 1, maxPerTxUsd: 0.01, maxCountPerHour: 1 });
    const { client, signed } = clientWithFakeScheme();
    withSpendRules(client, { rulesFile: home.rulesFile, historyDir: home.historyDir, payer: PAYER });
    const sameUrl = makePaymentRequired({ amount: "5000" });
    await client.createPaymentPayload(sameUrl);
    signed.length = 0;
    await assert.rejects(client.createPaymentPayload(sameUrl), /max_count_per_hour/);
    assert.deepEqual(signed, []);
  } finally {
    home.cleanup();
  }
});

test("twenty concurrent payments stay within max_per_day", async () => {
  const home = tempSpendHome();
  try {
    writeRules(home.rulesFile, { maxPerDayUsd: 0.07, maxPerTxUsd: 0.01 });
    const { client } = clientWithFakeScheme();
    withSpendRules(client, { rulesFile: home.rulesFile, historyDir: home.historyDir, payer: PAYER });
    const sameUrl = makePaymentRequired({ amount: "5000" });
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, () => client.createPaymentPayload(sameUrl)),
    );
    const ok = results.filter((r) => r.status === "fulfilled");
    const blocked = results.filter((r) => r.status === "rejected");
    assert.ok(blocked.some((r) => String((r as PromiseRejectedResult).reason).includes("max_per_day")));
    assert.equal(ok.length, 14);
    assert.equal(blocked.length, 6);
  } finally {
    home.cleanup();
  }
});

test("unreadable rules file blocks before signing", async () => {
  const home = tempSpendHome();
  try {
    writeFileSync(home.rulesFile, "not-json", { mode: 0o600 });
    chmodSync(home.rulesFile, 0o600);
    const { client, signed } = clientWithFakeScheme();
    withSpendRules(client, { rulesFile: home.rulesFile, historyDir: home.historyDir, payer: PAYER });
    await assert.rejects(client.createPaymentPayload(makePaymentRequired()), /spend rules file unreadable/);
    assert.deepEqual(signed, []);
  } finally {
    home.cleanup();
  }
});

test("unknown asset blocks before signing", async () => {
  const home = tempSpendHome();
  try {
    writeRules(home.rulesFile, BASE_RULES);
    const { client, signed } = clientWithFakeScheme();
    withSpendRules(client, { rulesFile: home.rulesFile, historyDir: home.historyDir, payer: PAYER });
    await assert.rejects(
      client.createPaymentPayload(makePaymentRequired({ asset: "0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef" })),
      /asset is not USDC/,
    );
    assert.deepEqual(signed, []);
  } finally {
    home.cleanup();
  }
});

test("payment creation failure releases the reservation", async () => {
  const home = tempSpendHome();
  try {
    writeRules(home.rulesFile, { maxPerDayUsd: 0.01, maxPerTxUsd: 0.02, maxCountPerHour: 10 });
    const failingClient = x402Client.fromConfig({
      spendControls: false,
      schemes: [
        {
          network: "eip155:8453",
          client: {
            scheme: "exact",
            async createPaymentPayload() {
              throw new Error("scheme failed");
            },
          },
        },
      ],
    });
    withSpendRules(failingClient, { rulesFile: home.rulesFile, historyDir: home.historyDir, payer: PAYER });
    const samePayment = makePaymentRequired({ amount: "10000" });
    await assert.rejects(failingClient.createPaymentPayload(samePayment), /scheme failed/);
    const { client, signed } = clientWithFakeScheme();
    withSpendRules(client, { rulesFile: home.rulesFile, historyDir: home.historyDir, payer: PAYER });
    await client.createPaymentPayload(samePayment);
    assert.deepEqual(signed, ["signed"]);
  } finally {
    home.cleanup();
  }
});

test("probeSpendRules reports allow without signing", async () => {
  const home = tempSpendHome();
  try {
    writeRules(home.rulesFile, BASE_RULES);
    const services = createSpendRulesServices({ rulesFile: home.rulesFile, historyDir: home.historyDir, payer: PAYER });
    const pr = makePaymentRequired();
    const verdict = await probeSpendRules(services, {
      paymentRequired: pr,
      selectedRequirements: pr.accepts[0] as (typeof pr.accepts)[0],
    });
    assert.deepEqual(verdict, { allow: true });
  } finally {
    home.cleanup();
  }
});

test("probeSpendRules on 402 JSON path fields", async () => {
  const home = tempSpendHome();
  try {
    writeRules(home.rulesFile, { maxPerDayUsd: 1, maxPerTxUsd: 0.001 });
    const services = createSpendRulesServices({ rulesFile: home.rulesFile, historyDir: home.historyDir, payer: PAYER });
    const pr = makePaymentRequired();
    const verdict = await probeSpendRules(services, {
      paymentRequired: pr,
      selectedRequirements: pr.accepts[0] as (typeof pr.accepts)[0],
    });
    assert.equal(verdict.allow, false);
    if (!verdict.allow) assert.equal(verdict.reason, "max_per_tx");
  } finally {
    home.cleanup();
  }
});

test("same resource url allows three payments until max_per_day", async () => {
  const home = tempSpendHome();
  try {
    writeRules(home.rulesFile, { maxPerDayUsd: 0.025, maxPerTxUsd: 0.01, maxCountPerHour: 100 });
    const sameUrl = makePaymentRequired({ amount: "10000" });
    const { client, signed } = clientWithFakeScheme();
    withSpendRules(client, { rulesFile: home.rulesFile, historyDir: home.historyDir, payer: PAYER });
    await client.createPaymentPayload(sameUrl);
    await client.createPaymentPayload(sameUrl);
    assert.equal(signed.length, 2);
    await assert.rejects(client.createPaymentPayload(sameUrl), /max_per_day/);
    assert.equal(signed.length, 2);
  } finally {
    home.cleanup();
  }
});

test("ten concurrent same url signs only up to max_per_day", async () => {
  const home = tempSpendHome();
  try {
    writeRules(home.rulesFile, { maxPerDayUsd: 0.05, maxPerTxUsd: 0.01, maxCountPerHour: 100 });
    const sameUrl = makePaymentRequired({ amount: "10000" });
    const { client, signed } = clientWithFakeScheme();
    withSpendRules(client, { rulesFile: home.rulesFile, historyDir: home.historyDir, payer: PAYER });
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => client.createPaymentPayload(sameUrl)),
    );
    const ok = results.filter((r) => r.status === "fulfilled");
    const blocked = results.filter((r) => r.status === "rejected");
    assert.equal(ok.length, 5);
    assert.equal(blocked.length, 5);
    assert.equal(signed.length, 5);
    assert.ok(blocked.every((r) => String((r as PromiseRejectedResult).reason).includes("max_per_day")));
  } finally {
    home.cleanup();
  }
});

test("one scheme failure does not release another in-flight reservation", async () => {
  const home = tempSpendHome();
  try {
    writeRules(home.rulesFile, { maxPerDayUsd: 0.02, maxPerTxUsd: 0.01, maxCountPerHour: 100 });
    const sameUrl = makePaymentRequired({ amount: "10000" });
    let releaseSlow: () => void;
    const slowGate = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    const slowSigned: string[] = [];
    const failingClient = x402Client.fromConfig({
      spendControls: false,
      schemes: [
        {
          network: NETWORK,
          client: {
            scheme: "exact",
            async createPaymentPayload() {
              throw new Error("scheme failed");
            },
          },
        },
      ],
    });
    const slowClient = x402Client.fromConfig({
      spendControls: false,
      schemes: [
        {
          network: NETWORK,
          client: {
            scheme: "exact",
            async createPaymentPayload(x402Version: number) {
              await slowGate;
              slowSigned.push("slow");
              return { x402Version, payload: { fake: true } };
            },
          },
        },
      ],
    });
    withSpendRules(failingClient, { rulesFile: home.rulesFile, historyDir: home.historyDir, payer: PAYER });
    withSpendRules(slowClient, { rulesFile: home.rulesFile, historyDir: home.historyDir, payer: PAYER });
    const failing = failingClient.createPaymentPayload(sameUrl);
    const slow = slowClient.createPaymentPayload(sameUrl);
    await assert.rejects(failing, /scheme failed/);
    releaseSlow!();
    await slow;
    assert.deepEqual(slowSigned, ["slow"]);
  } finally {
    home.cleanup();
  }
});

test("orphan reserved row still counts toward max_per_day", async () => {
  const home = tempSpendHome();
  try {
    writeRules(home.rulesFile, { maxPerDayUsd: 0.015, maxPerTxUsd: 0.01, maxCountPerHour: 100 });
    const services = createSpendRulesServices({ rulesFile: home.rulesFile, historyDir: home.historyDir, payer: PAYER });
    const requestKey = await spendLedgerRequestKey(RESOURCE_URL, false, NETWORK, PAYER);
    const reserve = await services.ledger.reservePayment({
      nowMs: Date.now(),
      amountMicros: "10000",
      network: NETWORK,
      testnet: ledgerTestnetForNetwork(NETWORK),
      payer: PAYER,
      payTo: PAY_TO,
      asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      host: "seller.example",
      resourceId: RESOURCE_URL,
      requestKey,
      named: false,
      jobKeys: [],
      evm: null,
      svm: null,
      tool: "local-spend-rules",
      intent: {
        payTo: PAY_TO,
        host: "seller.example",
        resourceId: RESOURCE_URL,
        recommendation: null,
        deliveryRate: null,
      },
    });
    assert.equal(reserve.ok, true);
    const { client, signed } = clientWithFakeScheme();
    withSpendRules(client, { rulesFile: home.rulesFile, historyDir: home.historyDir, payer: PAYER });
    await assert.rejects(client.createPaymentPayload(makePaymentRequired({ amount: "10000" })), /max_per_day/);
    assert.deepEqual(signed, []);
  } finally {
    home.cleanup();
  }
});

test("world-readable rules file blocks before signing", async () => {
  const home = tempSpendHome();
  try {
    writeRules(home.rulesFile, BASE_RULES);
    chmodSync(home.rulesFile, 0o666);
    const { client, signed } = clientWithFakeScheme();
    withSpendRules(client, { rulesFile: home.rulesFile, historyDir: home.historyDir, payer: PAYER });
    await assert.rejects(client.createPaymentPayload(makePaymentRequired()), /spend rules file invalid/);
    assert.deepEqual(signed, []);
  } finally {
    home.cleanup();
  }
});

test("two processes sharing a ledger stay within max_per_day", async () => {
  const home = tempSpendHome();
  try {
    writeRules(home.rulesFile, { maxPerDayUsd: 0.03, maxPerTxUsd: 0.01, maxCountPerHour: 100 });
    const worker = join(__dirname, "parallel-pay-worker.mjs");
    const baseEnv = {
      ...process.env,
      SPEND_RULES_FILE: home.rulesFile,
      SPEND_LEDGER_DIR: home.historyDir,
    };
    const run = () =>
      new Promise<{ code: number; ok: number; signed: number }>((resolve, reject) => {
        let stdout = "";
        const child = spawn(process.execPath, [worker], { env: baseEnv, stdio: ["ignore", "pipe", "pipe"] });
        child.stdout.on("data", (chunk) => {
          stdout += String(chunk);
        });
        child.on("error", reject);
        child.on("close", (code) => {
          const line = stdout.trim().split("\n").pop() ?? "";
          try {
            const parsed = JSON.parse(line) as { ok: number; signed: number };
            resolve({ code: code ?? 1, ok: parsed.ok, signed: parsed.signed });
          } catch {
            reject(new Error(`worker stdout not json: ${line}`));
          }
        });
      });
    const [a, b] = await Promise.all([run(), run()]);
    assert.equal(a.code, 0);
    assert.equal(b.code, 0);
    assert.equal(a.signed + b.signed, 3);
    assert.equal(a.ok, a.signed);
    assert.equal(b.ok, b.signed);
    const { client, signed } = clientWithFakeScheme();
    withSpendRules(client, { rulesFile: home.rulesFile, historyDir: home.historyDir, payer: PAYER });
    await assert.rejects(client.createPaymentPayload(makePaymentRequired({ amount: "10000" })), /max_per_day/);
    assert.deepEqual(signed, []);
  } finally {
    home.cleanup();
  }
});
const UPPER_0X = "0X5aaeb6053f3e94c9b9a09f33669435ceafa6beb2";

test("canonicalPayTo lowercases 0X eip155 addresses", () => {
  assert.equal(canonicalPayTo("eip155:8453", UPPER_0X), UPPER_0X.toLowerCase());
  assert.equal(canonicalPayTo("solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", UPPER_0X), UPPER_0X);
});

test("0X address is invalid in the rules file", () => {
  assert.equal(parseSpendRulesFileJson({ version: 1, rules: { maxPerDayUsd: 1, denyPayTo: [UPPER_0X] } }), null);
  assert.equal(
    parseSpendRulesFileJson({ version: 1, rules: { maxPerDayUsd: 1, perPayee: { [UPPER_0X]: { maxPerDayUsd: 1 } } } }),
    null,
  );
  assert.notEqual(
    parseSpendRulesFileJson({ version: 1, rules: { maxPerDayUsd: 1, denyPayTo: [UPPER_0X.toLowerCase()] } }),
    null,
  );
});

test("deny_pay_to matches 0X prefix on 402", async () => {
  const home = tempSpendHome();
  try {
    writeRules(home.rulesFile, { ...BASE_RULES, denyPayTo: [UPPER_0X.toLowerCase()] });
    const { client, signed } = clientWithFakeScheme();
    withSpendRules(client, { rulesFile: home.rulesFile, historyDir: home.historyDir, payer: PAYER });
    await assert.rejects(client.createPaymentPayload(makePaymentRequired({ payTo: UPPER_0X })), /deny_pay_to/);
    assert.deepEqual(signed, []);
  } finally {
    home.cleanup();
  }
});

test("group-writable rules directory blocks before signing", async () => {
  const home = tempSpendHome();
  try {
    writeRules(home.rulesFile, BASE_RULES);
    chmodSync(dirname(home.rulesFile), 0o775);
    const { client, signed } = clientWithFakeScheme();
    withSpendRules(client, { rulesFile: home.rulesFile, historyDir: home.historyDir, payer: PAYER });
    await assert.rejects(client.createPaymentPayload(makePaymentRequired()), /spend rules file invalid/);
    assert.deepEqual(signed, []);
  } finally {
    home.cleanup();
  }
});

const fileWith = (field: "perHost" | "perResourceId", key: string) =>
  parseSpendRulesFileJson({ version: 1, rules: { maxPerDayUsd: 1, [field]: { [key]: { maxPerDayUsd: 0.01 } } } });

test("a perHost key that no payment URL can produce refuses the file", () => {
  for (const key of ["bücher.example", "seller.example:443", "user:pass@seller.example", "https://seller.example", "seller.example/api", "2130706433", "::1", "seller.example.", ""]) {
    assert.equal(fileWith("perHost", key), null, key);
  }
  for (const key of ["xn--bcher-kva.example", "seller.example", "127.0.0.1", "[::1]"]) {
    assert.notEqual(fileWith("perHost", key), null, key);
  }
});

test("a perResourceId key that no payment URL can produce refuses the file", () => {
  for (const key of ["https://Seller.example/api", "https://seller.example./api", "https://seller.example:443/api", "https://u:p@seller.example/api", "https://seller.example/api#x", "https://seller.example", "seller.example/api", "ftp://seller.example/api"]) {
    assert.equal(fileWith("perResourceId", key), null, key);
  }
  for (const key of ["https://seller.example/", "https://seller.example/api?q=1", "https://seller.example:8443/api"]) {
    assert.notEqual(fileWith("perResourceId", key), null, key);
  }
});

const capCases: [string, "perHost" | "perResourceId", string, string, RegExp][] = [
  ["unicode host", "perHost", "xn--bcher-kva.example", "https://bücher.example./api", /host_max_per_day/],
  ["port and userinfo", "perHost", "seller.example", "https://user:pass@seller.example:444/api", /host_max_per_day/],
  ["IPv6 host", "perHost", "[::1]", "http://[::1]:8080/api", /host_max_per_day/],
  ["respelled resource url", "perResourceId", "https://seller.example/api", "https://u:p@Seller.Example.:443/api#top", /resource_max_per_day/],
];
for (const [name, field, key, url, reason] of capCases) {
  test(`${name} still meets its cap`, async () => {
    const home = tempSpendHome();
    try {
      writeRules(home.rulesFile, { maxPerDayUsd: 5, maxPerTxUsd: 1, [field]: { [key]: { maxPerDayUsd: 0.01 } } });
      const { client, signed } = clientWithFakeScheme();
      withSpendRules(client, { rulesFile: home.rulesFile, historyDir: home.historyDir, payer: PAYER });
      await client.createPaymentPayload(makePaymentRequired({ resourceUrl: url, amount: "1000" }));
      assert.deepEqual(signed, ["signed"]);
      await assert.rejects(client.createPaymentPayload(makePaymentRequired({ resourceUrl: url, amount: "100000" })), reason);
      assert.deepEqual(signed, ["signed"]);
    } finally {
      home.cleanup();
    }
  });
}

test("the README example shows the key that a payment matches", () => {
  const readme = readFileSync(join(__dirname, "../README.md"), "utf8");
  const shown = /For `([^`]+)` the key is `([^`]+)`/.exec(readme);
  assert.ok(shown);
  const [, url, key] = shown;
  assert.equal(canonicalResourceUrl(url!), key);
  assert.equal(fileWith("perResourceId", url!), null);
  assert.notEqual(fileWith("perResourceId", key!), null);
  const hosts = /for example ((?:`[^`]+`(?:, | or )?)+)\. Write each `perResourceId`/.exec(readme);
  assert.ok(hosts);
  const listed = [...hosts[1]!.matchAll(/`([^`]+)`/g)].map((m) => m[1]!);
  assert.equal(listed.length, 4);
  for (const host of listed) assert.notEqual(fileWith("perHost", host), null, host);
});
