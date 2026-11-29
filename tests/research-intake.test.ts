// WO-8 research intake: anonymous answers, off unless RESEARCH_INTAKE=1.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { INTAKE_MAX_CHARS, INTAKE_QUESTIONS, parseIntakeForm, researchIntakeEnabled } from "@/lib/research/intake";

const form = (o: Record<string, string>) => (name: string) => o[name] ?? null;

test("flag off by default", () => {
  const prev = process.env.RESEARCH_INTAKE;
  delete process.env.RESEARCH_INTAKE;
  assert.equal(researchIntakeEnabled(), false);
  if (prev !== undefined) process.env.RESEARCH_INTAKE = prev;
});

test("keeps only known questions, trims, and drops blanks", () => {
  const r = parseIntakeForm(form({ q1: "  yes, an allowlist  ", q2: "   ", name: "Alice", email: "a@b.c", quote_ok: "yes" }));
  assert.ok(r.ok);
  assert.deepEqual(r.answers, { q1: "yes, an allowlist" });
  assert.equal(r.quoteOk, true);
});

test("an empty form, an oversized answer and a filled honeypot store nothing", () => {
  assert.deepEqual(parseIntakeForm(form({})), { ok: false, error: "empty" });
  assert.deepEqual(parseIntakeForm(form({ q1: "x".repeat(INTAKE_MAX_CHARS + 1) })), { ok: false, error: "too_long" });
  assert.deepEqual(parseIntakeForm(form({ q1: "fine", website: "http://spam" })), { ok: false, error: "empty" });
});

test("the form asks the kit's questions in order, with no field for a name or email", () => {
  assert.deepEqual(
    INTAKE_QUESTIONS.map((q) => q.id),
    ["build", "q1", "q2", "q3", "q4", "q5", "q6", "q7", "q8", "more"],
  );
  const page = readFileSync("src/app/research/paying-sellers/page.tsx", "utf8");
  assert.doesNotMatch(page, /name="(email|name|company)"/);
  assert.match(page, /if \(!researchIntakeEnabled\(\)\) notFound\(\);/);
});

test("flag off: the page is a 404 and the privacy policy does not mention the form", async () => {
  delete process.env.RESEARCH_INTAKE;
  const { default: Page } = await import("@/app/research/paying-sellers/page");
  await assert.rejects(Page({ searchParams: Promise.resolve({}) }), (e: unknown) =>
    String((e as { digest?: string }).digest ?? e).includes("NEXT_HTTP_ERROR_FALLBACK;404"),
  );
  const privacy = readFileSync("src/app/legal/privacy/page.tsx", "utf8");
  assert.match(privacy, /researchIntakeEnabled\(\) \? \(/);
});

// 2026-11-30: DB 不通で制限が読めないときは「送信が多すぎる」と出さない。
import { intakeLimitStatus } from "@/lib/research/intake";
test("intake limit status: unavailable store is not reported as too many submissions", () => {
  assert.equal(intakeLimitStatus({ allowed: true }), null);
  assert.equal(intakeLimitStatus({ allowed: false }), "rate_limited");
  assert.equal(intakeLimitStatus({ allowed: false, unavailable: true }), "unavailable");
});
