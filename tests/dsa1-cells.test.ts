// DSA1 cells 1, 2, 3, 5, 6. Each assertion names the public behavior the audit failed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { agentCardForSettled } from "@/lib/a2a/agent-card";
import { DOCS_INDEX_DESCRIPTION, DOCS_INDEX_TITLE, docsJsonRedirect, wantsDocsJson } from "@/lib/docs/docs-index";
import { CHECK_SELLER } from "@/components/site/x402-answers";
import {
  HOME_BODY_WITHOUT_COUNT,
  HOME_BODY_WITH_COUNT,
  HOME_H1,
  homeBodyForSettledCount,
} from "@/lib/og/home-copy";
import { SITE_URL } from "@/lib/site-url";
import { HOME_TRY_LINE } from "@/lib/og/home-copy";

const read = (p: string) => readFileSync(p, "utf8");

const BANNED = /\b(?:safe|we)\b|every result|top 3/i;

test("cell 1: 17,000+ is one function, and the share image does not bake the count", () => {
  assert.equal(homeBodyForSettledCount(17_000).includes("17,000+"), true);
  assert.equal(homeBodyForSettledCount(16_999).includes("17,000"), false);
  assert.equal(homeBodyForSettledCount(null).includes("17,000"), false);
  assert.equal(homeBodyForSettledCount(Number.NaN).includes("17,000"), false);
  const og = read("src/app/opengraph-image.tsx");
  const page = read("src/app/page.tsx");
  assert.match(og, /homeBodyForSettledCount|homeDescription/);
  assert.match(page, /homeDescription/);
  assert.doesNotMatch(og, /HOME_OG_DESCRIPTION|HOME_BODY_WITH_COUNT/);
  assert.doesNotMatch(og, /17,000/);
});

test("cell 2: public sentences drop safe, we, every result, and top 3", () => {
  const card = JSON.stringify(agentCardForSettled(17_000));
  const spoken = [
    HOME_H1,
    HOME_BODY_WITH_COUNT,
    HOME_BODY_WITHOUT_COUNT,
    CHECK_SELLER.h1,
    CHECK_SELLER.title,
    CHECK_SELLER.description,
    ...CHECK_SELLER.lead,
    DOCS_INDEX_TITLE,
    DOCS_INDEX_DESCRIPTION,
    card,
  ];
  for (const text of spoken) assert.equal(BANNED.test(text), false, text);
  assert.match(`${CHECK_SELLER.h1} ${HOME_BODY_WITH_COUNT}`, /vet402/);
  assert.equal(CHECK_SELLER.title, CHECK_SELLER.h1);
  const sellerOg = read("src/app/x402/check-a-seller/opengraph-image.tsx");
  assert.doesNotMatch(sellerOg, /\bsafe\b/i);
});

test("cell 3: the home lede does not promise a question find or a paid find", () => {
  for (const text of [HOME_BODY_WITH_COUNT, HOME_BODY_WITHOUT_COUNT]) {
    assert.doesNotMatch(text, /ask which/i);
    assert.doesNotMatch(text, /paid\/find/);
    assert.match(text, /vet402/);
  }
  const tryJob = read("src/components/site/home/HomeTryJob.tsx");
  assert.match(tryJob, /\/api\/v1\/find\?/);
  assert.equal((tryJob.match(/\bfetch\(/g) ?? []).length, 1);
  assert.equal((tryJob.match(/\/api\/v1\/find\?/g) ?? []).length, 1);
  assert.equal((tryJob.match(/\/api\/v1\/check\?/g) ?? []).length, 1);
  assert.equal((tryJob.match(/type="submit"/g) ?? []).length, 1);
  assert.match(tryJob, /if \(value\.length < 3\) \{/);
  // More than 80 characters is said, never cut in silence (tests/home-mock-1227.test.ts presses it).
  assert.match(tryJob, /if \(!url && job\.length > 80\) \{/);
  assert.match(
    tryJob,
    /new URLSearchParams\(\{ q: job, call: "plain_get", max_usd: maxUsd, pay_network: "base", pay_asset: "USDC" \}\)/,
  );
  assert.match(readFileSync("src/lib/home/typed-url.ts", "utf8"), /u\.username = "";\s*u\.password = "";/);
  assert.match(tryJob, /const u = urlOf\(raw\);\s*return u\?\.protocol === "https:" \? u\.href : null;/);
  assert.match(tryJob, /res\.status === 402 \|\| \(res\.status === 429 && body\?\.error === "keyless_daily_limit"\)/);
  assert.match(
    tryJob,
    /const safeUrl = listedUrl\(alt\.url\);\s*let check: Check \| null;\s*try \{\s*check = await checkUrl\(alt\.url, alt\.call_with\?\.method, signal\);[\s\S]{0,260}?if \(!check \|\| !safeUrl\) continue;/,
  );
  assert.match(tryJob, /looksLikeUserinfoUrl/);
  // Two effects: the row picked from the public record, and a link that already carries a job (/?q=weather).
  // A page opened without a job asks nothing (tests/home-mock-1227.test.ts counts the requests).
  assert.equal((tryJob.match(/useEffect\(/g) ?? []).length, 2);
  assert.match(tryJob, /if \(!acted\.current && initialNeed\.trim\(\)\.length >= 3\) void begin\.current\(initialNeed, limitNow\.current\);/);
  assert.match(tryJob, /WORKBENCH_ASK/);
  assert.match(tryJob, /addEventListener\(WORKBENCH_ASK/);
  assert.doesNotMatch(tryJob, /\/api\/v1\/paid\/|VOUCH_PAYER|requestPayment/i);
  assert.equal(HOME_TRY_LINE, "Live x402 sellers. No key, no wallet, no payment.");
  assert.doesNotMatch(JSON.stringify(agentCardForSettled(null)), /\/api\/v1\/paid\/find/);
});

test("cell 5: /docs is HTML only when Accept includes text/html, otherwise the old 308", async () => {
  assert.equal(wantsDocsJson("text/html"), false);
  assert.equal(wantsDocsJson("text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"), false);
  assert.equal(wantsDocsJson("application/json, text/html"), false);
  assert.equal(wantsDocsJson(null), true);
  assert.equal(wantsDocsJson(""), true);
  assert.equal(wantsDocsJson("*/*"), true);
  assert.equal(wantsDocsJson("application/json"), true);
  assert.equal(wantsDocsJson("application/json, text/plain, */*"), true);
  const res = docsJsonRedirect();
  assert.equal(res.status, 308);
  assert.equal(res.headers.get("location"), "/docs/api");
  assert.equal(res.headers.get("refresh"), "0;url=/docs/api");
  assert.equal(await res.text(), "/docs/api");
  assert.equal(res.headers.get("content-type"), null);
  const config = read("next.config.ts");
  assert.doesNotMatch(config, /source:\s*"\/docs"/);
  const proxy = read("src/proxy.ts");
  assert.match(proxy, /wantsDocsJson/);
});

test("cell 6: agent card has the A2A required fields and only real URLs", () => {
  const card = agentCardForSettled(16_999);
  for (const key of [
    "name",
    "description",
    "supportedInterfaces",
    "version",
    "capabilities",
    "defaultInputModes",
    "defaultOutputModes",
    "skills",
  ]) {
    assert.equal(key in card, true, key);
  }
  assert.equal("protocolVersion" in card, false);
  assert.equal(card.description.includes("17,000"), false);
  assert.match(agentCardForSettled(17_000).description, /17,000\+/);
  const interfaces = card.supportedInterfaces;
  assert.ok(Array.isArray(interfaces) && interfaces.length >= 1);
  const first = interfaces[0]!;
  assert.equal(typeof first.url, "string");
  assert.equal(typeof first.protocolBinding, "string");
  assert.equal(first.protocolVersion, "1.0");
  assert.equal(first.url.startsWith(`${SITE_URL}/`), true);
  for (const skill of card.skills) {
    for (const key of ["id", "name", "description", "tags"]) assert.equal(key in skill, true, key);
  }
  const urls = JSON.stringify(card).match(/https:\/\/[^"\s]+/g) ?? [];
  assert.ok(urls.length >= 1);
  for (const url of urls) {
    const path = new URL(url).pathname;
    assert.doesNotMatch(path, /\/api\/v1\/paid\/find/);
    if (path === "/mcp") {
      assert.match(read("next.config.ts"), /source:\s*"\/mcp"/);
      assert.equal(existsSync("src/app/api/mcp/route.ts"), true);
      continue;
    }
    if (path === "/") continue;
    const route = `src/app${path}/route.ts`;
    const page = `src/app${path}/page.tsx`;
    assert.equal(existsSync(route) || existsSync(page), true, path);
  }
});
