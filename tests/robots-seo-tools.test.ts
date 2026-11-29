import assert from "node:assert/strict";
import { test } from "node:test";
import robots, { SEO_TOOL_CRAWLERS } from "@/app/robots";

type Rule = { userAgent?: string | string[]; allow?: string | string[]; disallow?: string | string[] };
const list = (v: string | string[] | undefined) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
const rules = () => (robots().rules as Rule[]) ?? [];
const ruleFor = (ua: string) => rules().find((r) => list(r.userAgent).includes(ua));

test("SEO backlink crawlers skip /observatory/e/ and keep the rest of the site", () => {
  for (const ua of SEO_TOOL_CRAWLERS) {
    const r = ruleFor(ua);
    assert.ok(r, `${ua} has its own rule`);
    assert.ok(list(r!.disallow).includes("/observatory/e/"), `${ua} skips /observatory/e/`);
    assert.ok(list(r!.disallow).includes("/api/"), `${ua} keeps the /api/ disallow`);
    assert.ok(list(r!.allow).includes("/"), `${ua} keeps /`);
  }
});

test("search engines and AI crawlers keep /observatory/e/", () => {
  for (const ua of ["*", "Bingbot", "ClaudeBot", "GPTBot", "PerplexityBot", "PetalBot"]) {
    // A crawler without its own group follows the * group.
    const r = ruleFor(ua) ?? ruleFor("*");
    assert.ok(r, `${ua} has a rule`);
    assert.ok(!list(r!.disallow).includes("/observatory/e/"), `${ua} still reads /observatory/e/`);
  }
});
