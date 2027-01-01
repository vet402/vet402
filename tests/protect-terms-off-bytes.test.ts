// python3 /Users/takeshi/Takeshi_Automation/output/1223/factory/memcap.py -- env -u DATABASE_URL npx tsx --test --test-force-exit --test-concurrency=2 tests/protect-terms-off-bytes.test.ts
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { renderEntryMarkdown } from "@/lib/front-door/entry";
import { allowedFindQueryKeys, parseFindDiscoveryOptions } from "@/lib/find/find-discovery-query";
import { attachProtectTermsToCheck } from "@/lib/protect-terms/attach";
import { protectTermsDisplayEnabled, protectTermsFetchEnabled } from "@/lib/protect-terms/config";
import { readProtectTermsForDisplay } from "@/lib/protect-terms/read";
import { checkSellerOutput } from "@/lib/mcp/schemas";
import { urlPrefixAnswerText } from "@/lib/url-prefix/answer";

const FIXTURE = join(process.cwd(), "tests/fixtures/protect-terms-lane-b-off.json");

function withFlagsOff<T>(fn: () => T): T {
  const keys = ["PROTECT_TERMS_ENABLED", "PROTECT_TERMS_FETCH_ENABLED", "PROTECT_RANKING_BLEND_ENABLED"] as const;
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  try {
    return fn();
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

test("off: display and fetch default false", () => {
  withFlagsOff(() => {
    assert.equal(protectTermsDisplayEnabled(), false);
    assert.equal(protectTermsFetchEnabled(), false);
  });
});

test("off: display read returns null while FETCH is on", async () => {
  await withFlagsOff(async () => {
    process.env.PROTECT_TERMS_FETCH_ENABLED = "true";
    assert.equal(await readProtectTermsForDisplay(), null);
  });
});

test("off: attach leaves the body object unchanged", async () => {
  await withFlagsOff(async () => {
    const body = { recommendation: "ALLOW", reason_codes: ["x"], next_action: "hold" };
    const out = await attachProtectTermsToCheck(body, {
      canonicalUrl: "https://shop.example.com/x",
      method: "GET",
      recommendation: "ALLOW",
      notInCatalog: false,
      payToFlagsCount: 0,
      fullUrlNeeded: false,
    });
    assert.equal(out, body);
    assert.equal("protect_terms" in out, false);
  });
});

test("off: check output schema omits protect_terms", () => {
  withFlagsOff(() => {
    assert.equal("protect_terms" in checkSellerOutput.shape, false);
  });
});

test("off: entry markdown bytes match fixture", () => {
  const expected = JSON.parse(readFileSync(FIXTURE, "utf8")) as { entry_markdown: string };
  const md = withFlagsOff(() => renderEntryMarkdown());
  assert.ok(Buffer.from(md, "utf8").equals(Buffer.from(expected.entry_markdown, "utf8")));
});

test("off: short answer bytes without protect line match fixture", () => {
  const expected = JSON.parse(readFileSync(FIXTURE, "utf8")) as { short_answer: string };
  const check = {
    recommendation: "ALLOW" as const,
    reason_codes: [] as string[],
    pay_to_flags: [] as string[],
    method: "GET",
    not_in_catalog: false,
    record_url: null,
    delivery: { settled_not_delivered: 0 },
  };
  const text = withFlagsOff(() =>
    urlPrefixAnswerText(check as unknown as Parameters<typeof urlPrefixAnswerText>[0], "https://shop.example.com/price", false),
  );
  assert.ok(Buffer.from(text, "utf8").equals(Buffer.from(expected.short_answer, "utf8")));
});

test("off: entry markdown has no T4 line", () => {
  withFlagsOff(() => {
    const md = renderEntryMarkdown();
    assert.doesNotMatch(md, /line changes no verdict/);
  });
});

test("off: find discovery keys match blend-off baseline when no discovery params", () => {
  withFlagsOff(() => {
    const params = new URLSearchParams("q=weather");
    assert.deepEqual([...allowedFindQueryKeys(params)], ["url", "q"]);
  });
});

test("off: check-handler only attaches on the free route", () => {
  const src = readFileSync(join(process.cwd(), "src/lib/api/check-handler.ts"), "utf8");
  assert.match(src, /if \(route\) \{\s*body = await attachProtectTermsToCheck/s);
});

test("find rows show only the public check fields", async () => {
  const { paidShownCheck, shownCheck } = await import("@/lib/find/find-checks");
  const check = {
    recommendation: "ALLOW" as const,
    reason_codes: [],
    checked_at: null,
    pay_to_flags: [],
    not_in_catalog: false,
    full_url_needed: false,
  };
  const shown = { recommendation: "ALLOW", reason_codes: [], checked_at: null };
  assert.deepEqual(shownCheck(check), shown);
  assert.deepEqual(paidShownCheck(check), shown);
});

test("on: the paid find refuses protect_supported as before", async () => {
  const { handleFind } = await import("@/lib/find/find-handler");
  const saved = process.env.PROTECT_TERMS_ENABLED;
  const ask = async () => {
    const res = await handleFind(new Request("https://vet402.com/api/v1/paid/find?q=weather&protect_supported=true"), {
      findAlternatives: async () => ({ fetchedAt: "2027-01-01T00:00:00.000Z", listings: [] }),
    });
    return `${res.status} ${await res.text()}`;
  };
  try {
    delete process.env.PROTECT_TERMS_ENABLED;
    const off = await ask();
    process.env.PROTECT_TERMS_ENABLED = "true";
    assert.equal(await ask(), off);
    assert.match(off, /^400 /);
  } finally {
    if (saved === undefined) delete process.env.PROTECT_TERMS_ENABLED;
    else process.env.PROTECT_TERMS_ENABLED = saved;
  }
});

test("the output schemas follow the switch in a fresh process", () => {
  const dump = 'import("./src/lib/mcp/schemas.ts").then((m) => { const s = m.default ?? m; process.stdout.write(JSON.stringify(s.z ? 0 : ["checkSellerOutput", "findSellersOutput"].map((n) => require("zod").z.toJSONSchema(s[n], { unrepresentable: "any" })))); })';
  const run = (flag: string) => {
    const r = spawnSync(process.execPath, ["--import", "tsx", "-e", dump], { env: { ...process.env, PROTECT_TERMS_ENABLED: flag }, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  const off = run("false");
  assert.ok(off.includes("untested"), "control: the find schema is in the dump");
  assert.doesNotMatch(off, /protect_terms/);
  const on = run("true");
  assert.equal(on.match(/"protect_terms":/g)?.length, 3, "the check, a seller row and an untested row");
  assert.ok(on.includes("none_with_protect_terms"));
});
