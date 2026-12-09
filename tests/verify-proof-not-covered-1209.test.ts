// ============================================================
// 2026-12-09: 証明の出る日（PROOF_FROM_DAY）より前の日の購入は、証明の API が 404 not_covered と答える。CLI の最後の行を
// error（exit 1）でなく not_covered（exit 5）にし、値が読めなかった場合と区別する。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { NOT_COVERED_EXIT, notCoveredVerdict, PROOF_FROM_DAY, run } from "../cli/verify-proof";

test("notCoveredVerdict: 404 not_covered だけを not_covered にする", () => {
  const v = notCoveredVerdict(404, { error: "not_covered", day: "2026-12-01" });
  assert.ok(v);
  assert.equal(v.code, NOT_COVERED_EXIT);
  assert.equal(NOT_COVERED_EXIT, 5);
  assert.match(v.line, new RegExp(`^not_covered \\(2026-12-01 is before ${PROOF_FROM_DAY}`));
  assert.equal(notCoveredVerdict(404, { error: "not_found" }), null);
  assert.equal(notCoveredVerdict(404, { error: "not_sealed_yet", day: "2026-12-11" }), null);
  assert.equal(notCoveredVerdict(500, { error: "not_covered" }), null);
  assert.equal(notCoveredVerdict(404, null), null);
});

async function runWith(fetchImpl: typeof fetch): Promise<{ code: number | null; out: string[]; err: unknown }> {
  const out: string[] = [];
  const origFetch = globalThis.fetch;
  const origLog = console.log;
  globalThis.fetch = fetchImpl;
  console.log = (...a: unknown[]) => out.push(a.join(" "));
  try {
    const code = await run("11111111-1111-1111-1111-111111111111", "https://vet402.example");
    return { code, out, err: null };
  } catch (e) {
    return { code: null, out, err: e };
  } finally {
    globalThis.fetch = origFetch;
    console.log = origLog;
  }
}

test("run: 12/10 より前の日の購入は最後の行が not_covered・exit 5（error と区別できる）", async () => {
  const r = await runWith((async (url: string) => {
    if (String(url).includes("/proof")) {
      return new Response(JSON.stringify({ error: "not_covered", day: "2026-12-01", message: "x" }), { status: 404, headers: { "content-type": "application/json" } });
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch);
  assert.equal(r.err, null);
  assert.equal(r.code, 5);
  assert.match(r.out.at(-1) ?? "", /^not_covered \(2026-12-01 is before 2026-12-10/);
});

test("run: not_covered 以外の 404 は今までどおり例外（CLI の最後の行は error）", async () => {
  const r = await runWith((async () =>
    new Response(JSON.stringify({ error: "not_found" }), { status: 404, headers: { "content-type": "application/json" } })) as unknown as typeof fetch);
  assert.equal(r.code, null);
  assert.match(String(r.err), /HTTP 404/);
});
