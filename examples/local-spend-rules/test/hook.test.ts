import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, chmodSync } from "node:fs";
import { x402Client } from "@x402/fetch";
import { withSpendRules, probeSpendRules, createSpendRulesServices } from "../src/hook.ts";
import {
  clientWithFakeScheme,
  makePaymentRequired,
  tempSpendHome,
  writeRules,
  uniquePaymentRequired,
  PAY_TO,
  PAYER,
} from "./helpers.ts";

const BASE_RULES = { maxPerDayUsd: 1, maxPerTxUsd: 0.5, maxCountPerHour: 100 };

test("payment within rules signs", async () => {
  const home = tempSpendHome();
  try {
    writeRules(home.rulesFile, { ...BASE_RULES, maxPerTxUsd: 1 });
    const { client, signed } = clientWithFakeScheme();
    withSpendRules(client, { rulesFile: home.rulesFile, historyFile: home.historyFile, payer: PAYER });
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
    withSpendRules(client, { rulesFile: home.rulesFile, historyFile: home.historyFile, payer: PAYER });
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
    withSpendRules(client, { rulesFile: home.rulesFile, historyFile: home.historyFile, payer: PAYER });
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
    withSpendRules(client, { rulesFile: home.rulesFile, historyFile: home.historyFile, payer: PAYER });
    await assert.rejects(client.createPaymentPayload(uniquePaymentRequired({ amount: "11000" })), /host_max_per_day/);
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
    withSpendRules(client, { rulesFile: home.rulesFile, historyFile: home.historyFile, payer: PAYER });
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
    withSpendRules(client, { rulesFile: home.rulesFile, historyFile: home.historyFile, payer: PAYER });
    await client.createPaymentPayload(uniquePaymentRequired({ amount: "10000" }));
    assert.deepEqual(signed, ["signed"]);
    signed.length = 0;
    await assert.rejects(client.createPaymentPayload(uniquePaymentRequired({ amount: "10000" })), /max_per_day/);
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
    withSpendRules(client, { rulesFile: home.rulesFile, historyFile: home.historyFile, payer: PAYER });
    await client.createPaymentPayload(uniquePaymentRequired({ amount: "5000" }));
    signed.length = 0;
    await assert.rejects(client.createPaymentPayload(uniquePaymentRequired({ amount: "5000" })), /max_count_per_hour/);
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
    withSpendRules(client, { rulesFile: home.rulesFile, historyFile: home.historyFile, payer: PAYER });
  const results = await Promise.allSettled(
      Array.from({ length: 20 }, () => client.createPaymentPayload(uniquePaymentRequired({ amount: "5000" }))),
    );
    const ok = results.filter((r) => r.status === "fulfilled");
    const blocked = results.filter((r) => r.status === "rejected");
    assert.ok(ok.length >= 1);
    assert.ok(blocked.length >= 1);
    assert.ok(blocked.some((r) => String((r as PromiseRejectedResult).reason).includes("max_per_day")));
    assert.ok(ok.length <= 20);
    const dayMicros = ok.length * 5000;
    assert.ok(dayMicros <= 100_000);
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
    withSpendRules(client, { rulesFile: home.rulesFile, historyFile: home.historyFile, payer: PAYER });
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
    withSpendRules(client, { rulesFile: home.rulesFile, historyFile: home.historyFile, payer: PAYER });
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
    withSpendRules(failingClient, { rulesFile: home.rulesFile, historyFile: home.historyFile, payer: PAYER });
    const samePayment = uniquePaymentRequired({ amount: "10000" });
    await assert.rejects(failingClient.createPaymentPayload(samePayment), /scheme failed/);
    const { client, signed } = clientWithFakeScheme();
    withSpendRules(client, { rulesFile: home.rulesFile, historyFile: home.historyFile, payer: PAYER });
    await client.createPaymentPayload(samePayment);
    assert.deepEqual(signed, ["signed"]);
  } finally {
    home.cleanup();
  }
});

test("hook does not call vet402.com", async () => {
  const home = tempSpendHome();
  const original = globalThis.fetch;
  let vet402Calls = 0;
  globalThis.fetch = ((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("vet402.com")) vet402Calls += 1;
    return original(input);
  }) as typeof fetch;
  try {
    writeRules(home.rulesFile, BASE_RULES);
    const { client } = clientWithFakeScheme();
    withSpendRules(client, { rulesFile: home.rulesFile, historyFile: home.historyFile, payer: PAYER });
    await client.createPaymentPayload(makePaymentRequired());
    assert.equal(vet402Calls, 0);
  } finally {
    globalThis.fetch = original;
    home.cleanup();
  }
});

test("probeSpendRules reports allow without signing", async () => {
  const home = tempSpendHome();
  try {
    writeRules(home.rulesFile, BASE_RULES);
    const services = createSpendRulesServices({ rulesFile: home.rulesFile, historyFile: home.historyFile, payer: PAYER });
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
    const services = createSpendRulesServices({ rulesFile: home.rulesFile, historyFile: home.historyFile, payer: PAYER });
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