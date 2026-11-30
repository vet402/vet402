import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { agentPageIndexable, agentPagePath, agentPayToRows, chainSlugFor, parseAgentIdParam } from "@/lib/erc8004-pages/agents";
import { ERC8004_FAQ } from "@/app/erc-8004/page";
import { GLOSSARY } from "@/app/x402/glossary/page";

test("agentId param accepts only a decimal tokenId", () => {
  assert.equal(parseAgentIdParam("94639"), "94639");
  assert.equal(parseAgentIdParam("007"), "7");
  assert.equal(parseAgentIdParam("0"), "0");
  assert.equal(parseAgentIdParam("0x10"), null);
  assert.equal(parseAgentIdParam("1;drop"), null);
  assert.equal(parseAgentIdParam(""), null);
});

test("chain slugs map to the three indexed chains only", () => {
  assert.equal(chainSlugFor("eip155:8453"), "base");
  assert.equal(chainSlugFor("eip155:1"), "ethereum");
  assert.equal(chainSlugFor("eip155:56"), "bnb-chain");
  assert.equal(chainSlugFor("eip155:10"), null);
  assert.equal(agentPagePath({ chainId: "eip155:8453", agentId: "12" }), "/erc-8004/agents/base/12");
});

test("an agent page is indexable only with a settled purchase", () => {
  assert.equal(agentPageIndexable([{ settled: 0 }, { settled: 0 }]), false);
  assert.equal(agentPageIndexable([{ settled: 0 }, { settled: 1 }]), true);
});

test("public answer copy keeps the house rules (no we, no semicolon, no dash punctuation)", () => {
  const texts = [
    ...ERC8004_FAQ.flatMap((q) => [q.question, q.answer]),
    ...GLOSSARY.flatMap((t) => [t.term, t.text]),
  ];
  for (const t of texts) {
    assert.ok(!/\bwe\b/i.test(t), `"we" in: ${t}`);
    assert.ok(!t.includes(";"), `semicolon in: ${t}`);
    assert.ok(!/\s[\u2013\u2014-]\s/.test(t), `dash punctuation in: ${t}`);
  }
});

test("the first ERC-8004 answer defines the term in its first sentence", () => {
  assert.match(ERC8004_FAQ[0].answer, /^ERC-8004 \(Trustless Agents\) is an Ethereum standard/);
});

test("an agent whose owner and agentWallet are the same payTo counts its purchases once", () => {
  // 2026-11-30 prod: /erc-8004/agents/base/94639 showed 1,124 attempts (562 + 562) for one payTo.
  const pay = "0xabf4fabd7c416fb67202e5f9002389fc75e2a9d0";
  const out = agentPayToRows([
    { payTo: pay, matchKind: "owner", purchases: 562, settled: 466 },
    { payTo: pay, matchKind: "agent_wallet", purchases: 562, settled: 466 },
  ]);
  assert.equal(out.rows.length, 1);
  assert.deepEqual(out.rows[0]!.matchedAs, ["owner", "agentWallet"]);
  assert.equal(out.purchases, 562);
  assert.equal(out.settled, 466);
});

test("different payTo addresses still add up, and case does not split one address", () => {
  const out = agentPayToRows([
    { payTo: "0xAAAA000000000000000000000000000000000001", matchKind: "agent_wallet", purchases: 3, settled: 2 },
    { payTo: "0xaaaa000000000000000000000000000000000001", matchKind: "owner", purchases: 3, settled: 2 },
    { payTo: "0xbbbb000000000000000000000000000000000002", matchKind: "owner", purchases: 10, settled: 9 },
  ]);
  assert.equal(out.rows.length, 2);
  assert.equal(out.rows[0]!.payTo, "0xbbbb000000000000000000000000000000000002");
  assert.deepEqual(out.rows[1]!.matchedAs, ["owner", "agentWallet"]);
  assert.equal(out.purchases, 13);
  assert.equal(out.settled, 11);
});

test("the agent page totals come from agentPayToRows, not a sum over match rows", () => {
  const src = readFileSync("src/app/erc-8004/agents/[chain]/[agentId]/page.tsx", "utf8");
  assert.ok(src.includes("agentPayToRows(d.rows)"));
  assert.ok(!/d\.rows\.reduce\(/.test(src), "page must not sum raw match rows");
});
