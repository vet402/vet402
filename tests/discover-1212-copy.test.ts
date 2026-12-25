// 2026-12-12 discover copy: home sentences, the 17,000 gate, tools/list lines, agent card, /docs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { agentCardForSettled } from "@/lib/a2a/agent-card";
import {
  DOCS_INDEX_DESCRIPTION,
  DOCS_INDEX_TITLE,
  docsJsonRedirect,
  wantsDocsJson,
} from "@/lib/docs/docs-index";
import { TOOL_TEXT } from "@/lib/mcp/text";
import {
  HOME_BODY_WITH_COUNT,
  HOME_BODY_WITHOUT_COUNT,
  HOME_CHECK_BUTTON,
  HOME_FIND_BUTTON,
  HOME_H1,
  HOME_H1_LINES,
  HOME_OG_TITLE,
  homeBodyForSettledCount,
} from "@/lib/og/home-copy";
import { settledFromPublicState } from "@/lib/observatory/public-settled-count";
import { CHECK_SELLER } from "@/components/site/x402-answers";

const read = (p: string) => readFileSync(p, "utf8");

test("HOME sentences are the approved lines, and the title fits 60", () => {
  assert.equal(HOME_H1, "Your agent's first x402 call should be one that delivers.");
  assert.equal(`${HOME_H1_LINES[0]} ${HOME_H1_LINES[1]}`, HOME_H1);
  assert.equal(HOME_OG_TITLE, HOME_H1);
  assert.ok(HOME_OG_TITLE.length <= 60, String(HOME_OG_TITLE.length));
  assert.equal(HOME_FIND_BUTTON, "Find an API that delivers");
  assert.equal(HOME_CHECK_BUTTON, "Check a seller");
  assert.equal(
    HOME_BODY_WITH_COUNT,
    "vet402 has paid x402 sellers 17,000+ times with its own money. Before your agent pays, match a delivered API.",
  );
  assert.ok(HOME_BODY_WITH_COUNT.length <= 155, String(HOME_BODY_WITH_COUNT.length));
  assert.ok(HOME_BODY_WITHOUT_COUNT.length <= 155, String(HOME_BODY_WITHOUT_COUNT.length));
  assert.equal(/\b(we|our|us)\b/i.test(`${HOME_H1} ${HOME_BODY_WITH_COUNT} ${HOME_BODY_WITHOUT_COUNT}`), false);
});

test("17,000+ is omitted when the public settled count is under 17,000 or unread", () => {
  assert.equal(homeBodyForSettledCount(17_000), HOME_BODY_WITH_COUNT);
  assert.equal(homeBodyForSettledCount(17_381), HOME_BODY_WITH_COUNT);
  assert.equal(
    homeBodyForSettledCount(18_160),
    "vet402 has paid x402 sellers 18,000+ times with its own money. Before your agent pays, match a delivered API.",
  );
  assert.equal(homeBodyForSettledCount(16_999), HOME_BODY_WITHOUT_COUNT);
  assert.equal(homeBodyForSettledCount(0), HOME_BODY_WITHOUT_COUNT);
  assert.equal(homeBodyForSettledCount(null), HOME_BODY_WITHOUT_COUNT);
  assert.equal(HOME_BODY_WITHOUT_COUNT.includes("17,000"), false);
  assert.equal(settledFromPublicState({ l1: { settled: 17381 } }), 17381);
  assert.equal(settledFromPublicState({ l1: { settled: "17381" } }), null);
  assert.equal(settledFromPublicState(null), null);
});

test("the home page sends the find button to the find field and the check button to the URL check", () => {
  const page = read("src/app/page.tsx");
  const link = read("src/components/site/home/FindFieldLink.tsx");
  const css = read("src/app/home.module.css");
  assert.match(page, /<FindFieldLink/);
  assert.match(page, /\{HOME_H1\}/);
  assert.doesNotMatch(page, /HOME_H1_LINES/);
  assert.match(link, /href=\{`#\$\{FIELD_ID\}`\}/);
  assert.match(link, /const FIELD_ID = "lp-find-q"/);
  assert.match(link, /field\.focus\(\{ preventScroll: true \}\)/);
  const title = css.slice(css.indexOf(".qTitle {"), css.indexOf(".qLede {"));
  assert.match(title, /text-wrap: balance;/);
  assert.doesNotMatch(css, /\.qTitle span/);
  assert.match(page, /href="#lp-check"/);
  assert.match(page, /HOME_FIND_BUTTON/);
  assert.match(page, /HOME_CHECK_BUTTON/);
  assert.match(page, /<FindDelivered/);
});

test("tools/list copy starts with the approved first sentences", () => {
  assert.match(TOOL_TEXT.find_x402_sellers.description, /^Which x402 API will actually deliver for this task\?/);
  assert.match(TOOL_TEXT.check_x402_seller.description, /^Did this x402 seller deliver when vet402 paid it\?/);
  assert.match(TOOL_TEXT.find_x402_sellers.description, /delivered rate of at least 80%/);
  assert.doesNotMatch(TOOL_TEXT.find_x402_sellers.description, /plain words/);
  assert.doesNotMatch(TOOL_TEXT.find_x402_sellers.description, /how to call it/);
  assert.equal(/\b(we|our|us)\b/i.test(TOOL_TEXT.find_x402_sellers.description), false);
  assert.equal(/\b(we|our|us)\b/i.test(TOOL_TEXT.check_x402_seller.description), false);
});

test("agent card names find and check, both mouths, and no unpaid transport", () => {
  const saved = {
    funnel: process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED,
    protect: process.env.SAFE_PAY_PLAN_PROTECT_ENABLED,
    blend: process.env.PROTECT_RANKING_BLEND_ENABLED,
    trust: process.env.AGENT_TRUST_PROFILE_ENABLED,
  };
  delete process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED;
  delete process.env.SAFE_PAY_PLAN_PROTECT_ENABLED;
  process.env.PROTECT_RANKING_BLEND_ENABLED = "false";
  delete process.env.AGENT_TRUST_PROFILE_ENABLED;
  try {
    const high = agentCardForSettled(17_381);
    const low = agentCardForSettled(16_999);
    for (const card of [high, low]) {
      const again = JSON.parse(JSON.stringify(card)) as typeof card;
      assert.equal("protocolVersion" in again, false);
      assert.equal(again.name, "vet402");
      assert.equal(again.capabilities.streaming, false);
      assert.equal(again.capabilities.pushNotifications, false);
      assert.equal("preferredTransport" in again, false);
      assert.equal(again.supportedInterfaces[0]?.protocolVersion, "1.0");
      assert.equal(again.supportedInterfaces[0]?.url.endsWith("/mcp"), true);
      assert.deepEqual(again.skills.map((s) => s.id), ["find", "check", "safe_pay_plan"]);
      assert.match(again.skills[0]!.description, /^Which x402 API will actually deliver for this task\?/);
      assert.match(again.skills[1]!.description, /^Did this x402 seller deliver when vet402 paid it\?/);
      assert.match(again.skills[0]!.description, /\/api\/v1\/find\?q=/);
      assert.match(again.skills[1]!.description, /\/api\/v1\/check\?url=/);
      assert.match(again.skills[1]!.description, /\/api\/v1\/paid\/check\?url=/);
      assert.doesNotMatch(JSON.stringify(again), /\/api\/v1\/paid\/find/);
      assert.equal(/\b(we|our|us)\b/i.test(JSON.stringify(again)), false);
      assert.doesNotMatch(again.skills[0]!.description, /plain words|how to call it/);
    }
    assert.match(high.description, /17,000\+/);
    assert.equal(low.description.includes("17,000"), false);
    assert.match(high.description, /^Your agent's first x402 call should be one that delivers\./);
  } finally {
    if (saved.funnel === undefined) delete process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED;
    else process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED = saved.funnel;
    if (saved.protect === undefined) delete process.env.SAFE_PAY_PLAN_PROTECT_ENABLED;
    else process.env.SAFE_PAY_PLAN_PROTECT_ENABLED = saved.protect;
    if (saved.blend === undefined) delete process.env.PROTECT_RANKING_BLEND_ENABLED;
    else process.env.PROTECT_RANKING_BLEND_ENABLED = saved.blend;
    if (saved.trust === undefined) delete process.env.AGENT_TRUST_PROFILE_ENABLED;
    else process.env.AGENT_TRUST_PROFILE_ENABLED = saved.trust;
  }
});

test("agent card flag-on skills keep find and check and add the enabled extras", () => {
  const saved = {
    funnel: process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED,
    protect: process.env.SAFE_PAY_PLAN_PROTECT_ENABLED,
    blend: process.env.PROTECT_RANKING_BLEND_ENABLED,
    trust: process.env.AGENT_TRUST_PROFILE_ENABLED,
  };
  process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED = "true";
  process.env.SAFE_PAY_PLAN_PROTECT_ENABLED = "true";
  process.env.AGENT_TRUST_PROFILE_ENABLED = "true";
  try {
    const card = agentCardForSettled(17_000);
    assert.deepEqual(card.skills.map((s) => s.id), [
      "find",
      "check",
      "agent_trust_profile",
      "safe_pay_plan",
    ]);
  } finally {
    if (saved.funnel === undefined) delete process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED;
    else process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED = saved.funnel;
    if (saved.protect === undefined) delete process.env.SAFE_PAY_PLAN_PROTECT_ENABLED;
    else process.env.SAFE_PAY_PLAN_PROTECT_ENABLED = saved.protect;
    if (saved.blend === undefined) delete process.env.PROTECT_RANKING_BLEND_ENABLED;
    else process.env.PROTECT_RANKING_BLEND_ENABLED = saved.blend;
    if (saved.trust === undefined) delete process.env.AGENT_TRUST_PROFILE_ENABLED;
    else process.env.AGENT_TRUST_PROFILE_ENABLED = saved.trust;
  }
});

test("/docs HTML index keeps a title, and JSON callers still get the 308 body", async () => {
  assert.equal(wantsDocsJson("application/json"), true);
  assert.equal(wantsDocsJson("application/json, text/plain, */*"), true);
  assert.equal(wantsDocsJson("text/html"), false);
  assert.equal(wantsDocsJson("text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"), false);
  assert.equal(wantsDocsJson("*/*"), true);
  assert.equal(wantsDocsJson(null), true);
  const res = docsJsonRedirect();
  assert.equal(res.status, 308);
  assert.equal(res.headers.get("content-type"), null);
  assert.equal(res.headers.get("location"), "/docs/api");
  assert.equal(res.headers.get("refresh"), "0;url=/docs/api");
  assert.equal(await res.text(), "/docs/api");
  const absolute = docsJsonRedirect("http://127.0.0.1:3212/docs");
  assert.equal(absolute.status, 308);
  assert.equal(absolute.headers.get("location"), "http://127.0.0.1:3212/docs/api");
  assert.equal(await absolute.text(), "http://127.0.0.1:3212/docs/api");
  const proxy = read("src/proxy.ts");
  assert.match(proxy, /\/docs\/json-redirect/);
  assert.doesNotMatch(proxy, /docsJsonRedirect\(/);
  const page = read("src/app/docs/page.tsx");
  assert.match(page, /DOCS_INDEX_TITLE/);
  assert.equal(DOCS_INDEX_TITLE, "x402 seller check and API finder docs");
  assert.ok(DOCS_INDEX_DESCRIPTION.length <= 155, String(DOCS_INDEX_DESCRIPTION.length));
  for (const href of ["/docs/api", "/docs/mcp", "/docs/receipts", "/docs/safe-pay", "/docs/after-payment"]) {
    assert.match(page, new RegExp(href.replaceAll("/", "\\/")));
  }
  assert.equal(/\b(we|our|us)\b/i.test(DOCS_INDEX_DESCRIPTION), false);
});

test("check-a-seller title and h1 name the question, and the lead stays", () => {
  assert.equal(CHECK_SELLER.h1, "vet402 checks an x402 seller before your agent pays");
  assert.doesNotMatch(CHECK_SELLER.h1, /\bsafe\b/i);
  assert.equal(CHECK_SELLER.title, CHECK_SELLER.h1);
  assert.match(CHECK_SELLER.lead[0] ?? "", /reading the purchases vet402 has made/);
  assert.equal(/\b(we|our|us)\b/i.test(CHECK_SELLER.h1), false);
  assert.doesNotMatch(CHECK_SELLER.lead.join(" "), /\bguarantee\b/i);
  const og = read("src/app/x402/check-a-seller/opengraph-image.tsx");
  assert.match(og, /const CHECK_SELLER_OG_TITLE = "Check an x402 seller before your agent pays"/);
  assert.doesNotMatch(og, /CHECK_SELLER\.title/);
  assert.doesNotMatch(og, /\bsafe\b/i);
});
