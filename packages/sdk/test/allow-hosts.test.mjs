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
  payChecked,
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

test("allowHosts: wildcard does not treat non-hostname intent hosts as suffix matches", () => {
  const rules = { ...BASE_RULES, allowHosts: ["*.example.com"] };
  for (const host of [
    "evil.com?.example.com",
    "evil.com#.example.com",
    "evil.com/.example.com",
    "evil.com@.example.com",
    "a%2f.example.com",
  ]) {
    assert.equal(evaluateSpendRules(rules, intent({ host }), [], NOW).refusedBy, "host_not_allowed", host);
  }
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
  assert.equal(parseSpendRulesFileJson({ version: 1, rules: { maxPerDayUsd: 1, allowHosts: [" api.exa.ai "] } }), null);
  assert.equal(
    evaluateSpendRules({ ...BASE_RULES, allowHosts: [" api.exa.ai "] }, intent(), [], NOW).refusedBy,
    "invalid_rules",
  );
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
  assert.equal(isAllowHostEntryValid("xn--bcher-kva.example"), true);
  assert.equal(isAllowHostEntryValid("203.0.113.10"), true);
  assert.equal(isAllowHostEntryValid(" api.exa.ai "), false);
  assert.equal(isAllowHostEntryValid("api.exa.ai "), false);
  assert.equal(isAllowHostEntryValid("api.exa.ai\n"), false);
  assert.equal(isAllowHostEntryValid(" *.bad "), false);
  assert.equal(isAllowHostEntryValid("foo:bar"), false);
  assert.equal(isAllowHostEntryValid("a..b"), false);
  assert.equal(isAllowHostEntryValid(".example.com"), false);
  assert.equal(isAllowHostEntryValid("mañana.example.com"), false);
  assert.equal(isAllowHostEntryValid("2001:db8::1"), false);
  assert.equal(isAllowHostEntryValid("api.exa.ai.:443"), true);
});

test("allowHosts: invalid entries refuse invalid_rules instead of matching nothing", () => {
  for (const host of ["foo:bar", "a..b", ".example.com"]) {
    const d = evaluateSpendRules({ ...BASE_RULES, allowHosts: [host] }, intent(), [], NOW);
    assert.equal(d.refusedBy, "invalid_rules", host);
  }
});

test("perHost caps: duplicate hostKey entries use the tighter cap per field", () => {
  const rules = {
    ...BASE_RULES,
    perHost: {
      "api.x.com": { maxPerDayUsd: 1 },
      "API.x.com.": { maxPerDayUsd: 0.01, maxCountPerHour: 5 },
    },
  };
  assert.equal(evaluateSpendRules(rules, intent({ host: "api.x.com", amountUsd: 0.05 }), [], NOW).refusedBy, "host_max_per_day");
  const swapped = {
    ...BASE_RULES,
    perHost: {
      "API.x.com.": { maxCountPerHour: 5, maxPerDayUsd: 0.01 },
      "api.x.com": { maxPerDayUsd: 1 },
    },
  };
  assert.equal(evaluateSpendRules(swapped, intent({ host: "api.x.com", amountUsd: 0.05 }), [], NOW).refusedBy, "host_max_per_day");
});

test("perHost caps: trailing dot and port on map keys do not loosen limits", () => {
  const rules = {
    ...BASE_RULES,
    perHost: { "api.x.com.:443": { maxPerDayUsd: 0.01 } },
  };
  assert.equal(evaluateSpendRules(rules, intent({ host: "api.x.com", amountUsd: 0.05 }), [], NOW).refusedBy, "host_max_per_day");
  assert.equal(
    evaluateSpendRules(rules, intent({ host: "api.x.com.:443", amountUsd: 0.05 }), [], NOW).refusedBy,
    "host_max_per_day",
  );
});

test("createVet402Fetch: 307 from allowed seller to disallowed seller signs zero times", async () => {
  const dir = mkdtempSync(join(tmpdir(), "allow-hosts-307-"));
  dirs.push(dir);
  const a = "https://a.example/v1/q";
  const b = "https://b.example/v1/q";
  const rulesPath = join(dir, "spend-rules.json");
  writeFileSync(
    rulesPath,
    JSON.stringify({ version: 1, rules: { maxPerDayUsd: 10, allowHosts: ["a.example"] } }),
    { mode: 0o600 },
  );
  const ledger = createTestSpendLedger(dir, 10, { rulesPath });
  const signs = [];
  const account = countedEvmAccount(signs);
  const fetchImpl = withAutoResolve(async (url, init = {}) => {
    const u = String(url);
    if (u === a && init.redirect === "error") {
      return new Response(null, { status: 307, headers: { Location: b } });
    }
    if (u === b) return payFetch(okAccept, allowDecision())(url, init);
    return payFetch(okAccept, allowDecision())(url, init);
  });
  const vet402Fetch = createVet402Fetch({
    account,
    fetch: fetchImpl,
    spendLedger: ledger,
    policy: paidPolicy(),
    maxUsd: 1,
  });
  await assert.rejects(vet402Fetch(a), (err) => {
    assert.match(String(err), /vet402 refused/);
    assert.ok(err.result.reasonCodes.includes("no_payment_request"));
    return true;
  });
  assert.equal(signs.length, 0);
});

test("payChecked: URL host not on allowHosts signs zero times", async () => {
  const dir = mkdtempSync(join(tmpdir(), "allow-hosts-pc-"));
  dirs.push(dir);
  const rulesPath = join(dir, "spend-rules.json");
  writeFileSync(
    rulesPath,
    JSON.stringify({ version: 1, rules: { maxPerDayUsd: 10, allowHosts: ["a.example"] } }),
    { mode: 0o600 },
  );
  const ledger = createTestSpendLedger(dir, 10, { rulesPath });
  const signs = [];
  const account = countedEvmAccount(signs);
  const store = join(dir, "pay-checked.jsonl");
  const fetchImpl = withAutoResolve(payFetch(okAccept, allowDecision()));
  const r = await payChecked({
    url: B,
    amountUsd: 0.05,
    account,
    fetch: fetchImpl,
    spendLedger: ledger,
    store,
    rules: { maxPerDayUsd: 10, maxPerTxUsd: 1, allowHosts: ["a.example"], requireAllow: true },
  });
  assert.equal(signs.length, 0);
  assert.equal(r.refusedBy, "host_not_allowed");
});
test("a payee cap is matched by the whole payee, so a tighter cap is not replaced by a looser one", () => {
  const perPayee = { "alice:2": { maxPerDayUsd: 100 }, "alice:1": { maxPerDayUsd: 0.01 } };
  const r = evaluateSpendRules({ maxPerDayUsd: 5, maxPerTxUsd: 1, perPayee }, intent({ payTo: "alice:1" }), [], NOW);
  assert.equal(r.allow, false);
  assert.equal(r.refusedBy, "payee_max_per_day");
});
