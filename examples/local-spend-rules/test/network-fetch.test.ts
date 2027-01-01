import { test } from "node:test";
import assert from "node:assert/strict";
import { withSpendRules } from "../src/hook.ts";
import { clientWithFakeScheme, makePaymentRequired, tempSpendHome, writeRules, PAYER } from "./helpers.ts";

const BASE_RULES_LOCAL = { maxPerDayUsd: 1, maxPerTxUsd: 0.5, maxCountPerHour: 100 };

test("global fetch mock isolation", async (t) => {
  await t.test("hook makes no network calls of its own", async () => {
    const home = tempSpendHome();
    const original = globalThis.fetch;
    globalThis.fetch = (() => {
      throw new Error("unexpected fetch in spend rules hook path");
    }) as typeof fetch;
    try {
      writeRules(home.rulesFile, BASE_RULES_LOCAL);
      const { client } = clientWithFakeScheme();
      withSpendRules(client, { rulesFile: home.rulesFile, historyDir: home.historyDir, payer: PAYER });
      await client.createPaymentPayload(makePaymentRequired());
    } finally {
      globalThis.fetch = original;
      home.cleanup();
    }
  });

  await t.test("dry-run does not follow redirects on http urls", async () => {
    const home = tempSpendHome();
    const original = globalThis.fetch;
    let redirectMode: RequestRedirect | undefined;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      redirectMode = init?.redirect;
      const body = makePaymentRequired();
      return Promise.resolve(
        new Response(JSON.stringify(body), { status: 402, headers: { "content-type": "application/json" } }),
      );
    }) as typeof fetch;
    try {
      const { loadPaymentRequired } = await import("../src/dry-run-load.ts");
      const loaded = await loadPaymentRequired("https://redirect.example/402");
      assert.equal(redirectMode, "error");
      assert.ok(loaded);
    } finally {
      globalThis.fetch = original;
      home.cleanup();
    }
  });
});