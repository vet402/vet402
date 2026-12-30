import "./_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  evaluateSpendRules,
  isAllowHostEntryValid,
  createVet402Fetch,
  safePay,
} from "../dist/index.js";
import { parseSpendRulesFileJson } from "../dist/spend-rules-file.js";
import { world, payToOf } from "./_safe-pay-harness.mjs";
import {
  createTestSpendLedger,
  countedEvmAccount,
  paidPolicy,
  RESOURCE,
  payFetch,
  okAccept,
  allowDecision,
} from "./_spend-ledger-pay-harness.mjs";
import { withAutoResolve } from "./_pay-or-refuse-harness.mjs";

const NOW = Date.parse("2026-11-08T12:00:00.000Z");
const PAY_TO = "0x" + "11".repeat(20);
const intent = (p = {}) => ({
  payTo: PAY_TO,
  host: "api.exa.ai",
  resourceId: "r-1",
  amountUsd: 0.05,
  recommendation: "ALLOW",
  deliveryRate: 0.98,
  ...p,
});
const BASE_RULES = { maxPerDayUsd: 5, maxPerTxUsd: 1 };

const A = "https://a.example/v1/q";
const B = "https://b.example/v1/q";
const H = "f".repeat(64);
const allow = (i, over = {}) => ({ verdict: "ALLOW", amount: "10000", payTo: payToOf(i), hash: H, ...over });
const blockWith = (alts, over = {}) => ({ verdict: "BLOCK", amount: "10000", payTo: payToOf(0), hash: H, alternatives: alts, ...over });

const dirs = [];
test.after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

test("allowHosts absent: same as before", () => {
  const d = evaluateSpendRules(BASE_RULES, intent({ host: "blocked.example" }), [], NOW);
  assert.equal(d.allow, true);
});

test("allowHosts: exact hostname match passes", () => {
  const rules = { ...BASE_RULES, allowHosts: ["api.exa.ai"] };
  assert.equal(evaluateSpendRules(rules, intent(), [], NOW).allow, true);
});

test("allowHosts: wildcard matches subdomains not apex or suffix tricks", () => {
  const rules = { ...BASE_RULES, allowHosts: ["*.example.com"] };
  assert.equal(evaluateSpendRules(rules, intent({ host: "sub.example.com" }), [], NOW).allow, true);
  assert.equal(evaluateSpendRules(rules, intent({ host: "a.b.example.com" }), [], NOW).allow, true);
  assert.equal(evaluateSpendRules(rules, intent({ host: "example.com" }), [], NOW).refusedBy, "host_not_allowed");
  assert.equal(evaluateSpendRules(rules, intent({ host: "evil-example.com" }), [], NOW).refusedBy, "host_not_allowed");
  assert.equal(evaluateSpendRules(rules, intent({ host: "example.com.evil.org" }), [], NOW).refusedBy, "host_not_allowed");
});

test("allowHosts: empty array blocks every host", () => {
  const rules = { ...BASE_RULES, allowHosts: [] };
  assert.equal(evaluateSpendRules(rules, intent(), [], NOW).refusedBy, "host_not_allowed");
});

test("allowHosts: six invalid shapes refuse invalid_rules", () => {
  const badRules = [
    { allowHosts: "api.exa.ai" },
    { allowHosts: [1] },
    { allowHosts: [""] },
    { allowHosts: ["https://api.exa.ai/path"] },
    { allowHosts: ["api.exa.ai/extra"] },
    { allowHosts: ["*.com"] },
  ];
  for (const extra of badRules) {
    const d = evaluateSpendRules({ ...BASE_RULES, ...extra }, intent(), [], NOW);
    assert.equal(d.refusedBy, "invalid_rules", JSON.stringify(extra));
  }
  assert.equal(parseSpendRulesFileJson({ version: 1, rules: { maxPerDayUsd: 1, allowHosts: ["*.com"] } }), null);
});

test("allowHosts: port, case, and trailing dot on intent host", () => {
  const rules = { ...BASE_RULES, allowHosts: ["api.exa.ai"] };
  assert.equal(evaluateSpendRules(rules, intent({ host: "API.EXA.AI:8443" }), [], NOW).allow, true);
  assert.equal(evaluateSpendRules(rules, intent({ host: "api.exa.ai." }), [], NOW).allow, true);
});

test("allowHosts: empty or unreadable intent host is refused", () => {
  const rules = { ...BASE_RULES, allowHosts: ["api.exa.ai"] };
  assert.equal(evaluateSpendRules(rules, intent({ host: "" }), [], NOW).refusedBy, "host_not_allowed");
  assert.equal(evaluateSpendRules(rules, intent({ host: "   " }), [], NOW).refusedBy, "host_not_allowed");
});

test("host_not_allowed runs before deny_pay_to", () => {
  const rules = { ...BASE_RULES, allowHosts: ["api.exa.ai"], denyPayTo: [PAY_TO] };
  assert.equal(evaluateSpendRules(rules, intent({ host: "other.example", payTo: PAY_TO }), [], NOW).refusedBy, "host_not_allowed");
});

test("README spend rules example runs", () => {
  const d = evaluateSpendRules(
    { maxPerTxUsd: 0.1, requireAllow: true, minDeliveryRate: 0.9 },
    {
      payTo: "0x" + "11".repeat(20),
      host: "api.example.org",
      resourceId: "r-1",
      amountUsd: 0.05,
      recommendation: "ALLOW",
      deliveryRate: 0.98,
    },
    [],
    Date.now(),
  );
  assert.equal(d.allow, true);
});

test("safePay: alternative host not on allowHosts signs zero times", async () => {
  const dir = mkdtempSync(join(tmpdir(), "allow-hosts-sp-"));
  dirs.push(dir);
  const rulesPath = join(dir, "spend-rules.json");
  writeFileSync(
    rulesPath,
    JSON.stringify({ version: 1, rules: { maxPerDayUsd: 10, allowHosts: ["a.example"] } }),
    { mode: 0o600 },
  );
  const ledger = createTestSpendLedger(dir, 10, { rulesPath });
  const w = world({ [A]: blockWith([{ url: B, hash: H }]), [B]: allow(1) });
  const signs = [];
  const account = countedEvmAccount(signs);
  const r = await safePay(A, undefined, {
    account,
    fetch: w.fetchImpl,
    spendLedger: ledger,
    policy: paidPolicy(),
    maxUsd: 1,
    maxAttempts: 5,
  });
  assert.equal(signs.length, 0);
  assert.equal(w.seen.eip3009.length, 0);
  assert.ok(r.reasonCodes.includes("spend_rule_refused") || r.attempts.some((a) => a.outcome === "refused"));
});

test("createVet402Fetch: pay URL host not on allowHosts signs zero times", async () => {
  const dir = mkdtempSync(join(tmpdir(), "allow-hosts-fetch-"));
  dirs.push(dir);
  const rulesPath = join(dir, "spend-rules.json");
  writeFileSync(
    rulesPath,
    JSON.stringify({ version: 1, rules: { maxPerDayUsd: 10, allowHosts: ["other.example"] } }),
    { mode: 0o600 },
  );
  const ledger = createTestSpendLedger(dir, 10, { rulesPath });
  const signs = [];
  const account = countedEvmAccount(signs);
  const fetchImpl = withAutoResolve(payFetch(okAccept, allowDecision()));
  const vet402Fetch = createVet402Fetch({
    account,
    fetch: fetchImpl,
    spendLedger: ledger,
    policy: paidPolicy(),
    maxUsd: 1,
  });
  await assert.rejects(vet402Fetch(RESOURCE), /vet402 refused/);
  assert.equal(signs.length, 0);
});

test("isAllowHostEntryValid accepts setup-style hosts", () => {
  assert.equal(isAllowHostEntryValid("api.exa.ai"), true);
  assert.equal(isAllowHostEntryValid("*.example.com"), true);
  assert.equal(isAllowHostEntryValid(" *.bad "), false);
});