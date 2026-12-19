// 2026-12-08 audit N-2 / N-4: the record page draws the verdict on the server, and the free probe line
// no longer reads like the verdict.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readRecordPageCheck } from "@/lib/verdict/record-page-check";
import type { CheckJson } from "@/lib/verdict/fetch-check";

const PAGE = readFileSync("src/app/observatory/e/[id]/page.tsx", "utf8");
const CARD = readFileSync("src/components/site/verdict/SellerVerdictCard.tsx", "utf8");
const body = { recommendation: "ALLOW", reason_codes: [] } as unknown as CheckJson;

test("server read returns the check body", async () => {
  assert.equal(await readRecordPageCheck("https://api.example.com/v1/x", { reader: async () => body }), body);
});

test("a slow read gives null so the page never waits past the timeout", async (t) => {
  // Fake timers: under a loaded `npm test` the real 20 ms timeout can fire late and look like a hang.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const slow = () => new Promise<CheckJson>((r) => setTimeout(() => r(body), 200));
  const pending = readRecordPageCheck("https://api.example.com/v1/x", { reader: slow, timeoutMs: 20 });
  t.mock.timers.tick(20);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(await pending, null);
  t.mock.timers.reset();
});

test("a failed read gives null (the card falls back to the browser read)", async () => {
  assert.equal(
    await readRecordPageCheck("https://api.example.com/v1/x", {
      reader: async () => {
        throw new Error("db down");
      },
    }),
    null,
  );
});

test("path templates are not read (one URL cannot stand for them)", async () => {
  let called = false;
  const r = await readRecordPageCheck("https://api.example.com/v1/{id}", {
    reader: async () => {
      called = true;
      return body;
    },
  });
  assert.equal(r, null);
  assert.equal(called, false);
});

test("the card skips the browser fetch when the server passed a check", () => {
  assert.match(CARD, /if \(initial\) return;/);
  assert.match(CARD, /initial \? \{ kind: "ok"/);
});

test("the free probe line says it is the free probe, and keeps the canary's words", () => {
  assert.match(PAGE, /Free probe \(no payment\), published state:/);
  assert.doesNotMatch(PAGE, /<span>Endpoint record \(L0 · L1\)<\/span>/);
  assert.match("Free probe (no payment), published state: pass", /Published state:\s*([a-z]+)/i);
});
