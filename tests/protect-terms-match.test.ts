// matchProtectTerms: every condition on its own, at its edge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { displayableKeys, matchProtectTerms, usdcText, type ProtectTermsItem, type ProtectTermsOffer, type ProtectTermsQuery } from "@/lib/protect-terms/match";

const NOW = Date.UTC(2027, 0, 20, 10, 5);
const SEC = NOW / 1000;
const HOUR = 3_600_000;
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const ORIGIN = "https://shop.example.com";
const HASH = `0x${"ab".repeat(32)}`;
const HASH_2 = `0x${"cd".repeat(32)}`;

const offer = (over: Partial<ProtectTermsOffer> = {}): ProtectTermsOffer => ({
  network: "eip155:8453", token: USDC, orderMin: "500000", orderMax: "2000000", payerCanReclaimAfterSecondsMax: 3600, ...over,
});
const item = (over: Partial<ProtectTermsItem> = {}): ProtectTermsItem => ({
  origin: ORIGIN, method: "GET", path: "/price", declarationHash: HASH, requiredKeys: ["price", "symbol"], termsSince: SEC - 7200, offers: [offer()], ...over,
});
const mark = (over: Record<string, unknown> = {}, amount = "500000") => ({
  offers: [{ network: "eip155:8453", asset: USDC, amount }], origin: ORIGIN, declaration_hash: HASH, ...over,
});
type Over = Partial<Omit<ProtectTermsQuery, "answer">> & { answer?: Partial<ProtectTermsQuery["answer"]>; items?: ProtectTermsItem[] };
function run({ answer, items, ...over }: Over = {}) {
  return matchProtectTerms({
    terms: { asOf: SEC - 60, validUntil: SEC + 1140, items: items ?? [item()] },
    trust: "ALLOW",
    listing: { url: `${ORIGIN}/price`, method: "GET" },
    probe: { probedAtMs: NOW - HOUR, mark: mark() },
    nowMs: NOW,
    ...over,
    answer: { recommendation: "ALLOW", notInCatalog: false, payToFlags: 0, fullUrlNeeded: false, ...answer },
  });
}
const shown = (name: string, over: Over) => assert.ok(run(over), `shown: ${name}`);
const hidden = (name: string, over: Over) => assert.equal(run(over), null, `hidden: ${name}`);

test("all conditions met: the terms, with the older of the two times", () => {
  assert.deepEqual(run(), {
    network: "eip155:8453", orderMinUsdc: "0.50", orderMaxUsdc: "2.00", requiredKeys: ["price", "symbol"], payerCanReclaimAfterSecondsMax: 3600, asOfMs: NOW - HOUR,
  });
  assert.equal(run({ probe: { probedAtMs: NOW - 1000, mark: mark() } })?.asOfMs, NOW - 60_000);
});

test("the verdict", () => {
  shown("WARN", { answer: { recommendation: "WARN" } });
  shown("a listing without a verdict", { answer: { recommendation: null } });
  hidden("BLOCK", { answer: { recommendation: "BLOCK" } });
  hidden("a word that is not known", { answer: { recommendation: "OTHER" } });
  hidden("not in the catalog", { answer: { recommendation: null, notInCatalog: true } });
  hidden("a flagged recipient", { answer: { payToFlags: 1 } });
  hidden("the full URL is needed", { answer: { fullUrlNeeded: true } });
});

test("nothing to read", () => {
  hidden("no terms", { terms: null });
  hidden("no items", { items: [] });
  hidden("no L0 row", { probe: null });
  hidden("an L0 row without the note", { probe: { probedAtMs: NOW - HOUR, mark: undefined } });
  hidden("an L0 row without a readable time", { probe: { probedAtMs: Number.NaN, mark: mark() } });
});

test("origin, path and method", () => {
  const at = (url: string, method: string | null = "GET"): Over => ({ listing: { url, method } });
  shown("a query", at(`${ORIGIN}/price?symbol=ETH`));
  shown("a trailing slash", at(`${ORIGIN}/price/`));
  shown("host and method in another case", at("https://SHOP.example.com/price", "get"));
  hidden("http", at("http://shop.example.com/price"));
  hidden("www", at("https://www.shop.example.com/price"));
  hidden("a host that ends the same", at("https://evilshop.example.com/price"));
  hidden("a port", at(`${ORIGIN}:8443/price`));
  hidden("a path below", at(`${ORIGIN}/price/eth`));
  hidden("a path above", at(`${ORIGIN}/`));
  hidden("a path in another case", at(`${ORIGIN}/Price`));
  hidden("another method", at(`${ORIGIN}/price`, "POST"));
  hidden("no method", at(`${ORIGIN}/price`, null));
  hidden("not a URL", at("price"));
  shown("the root path", { ...at(`${ORIGIN}/`), items: [item({ path: "/" })] });
  for (const path of ["", "?x=1", "#x"]) hidden(`a path without a slash (${path})`, { ...at(`${ORIGIN}/`), items: [item({ path })] });
  hidden("a path that moves the host", { items: [item({ path: "@evil.example.com/price" })], listing: { url: "https://evil.example.com/price", method: "GET" } });
});

test("the note names the declaration in use", () => {
  hidden("another hash", { probe: { probedAtMs: NOW - HOUR, mark: mark({ declaration_hash: HASH_2 }) } });
  hidden("another origin", { probe: { probedAtMs: NOW - HOUR, mark: mark({ origin: "https://other.example.com" }) } });
  shown("a hash in upper case", { items: [item({ declarationHash: `0x${"AB".repeat(32)}` })] });
  const loose = item({ declarationHash: HASH_2, requiredKeys: ["ok"] });
  for (const items of [[loose, item()], [item(), loose]]) assert.deepEqual(run({ items })?.requiredKeys, ["price", "symbol"]);
  hidden("two declarations, neither in use", { items: [loose, item({ declarationHash: `0x${"ef".repeat(32)}` })] });
});

test("times, each at its edge", () => {
  const read = (probedAtMs: number, termsSince = SEC - 72 * 3600): Over => ({ probe: { probedAtMs, mark: mark() }, items: [item({ termsSince })] });
  shown("read 48 hours ago", read(NOW - 48 * HOUR));
  hidden("read 48 hours and 1 ms ago", read(NOW - 48 * HOUR - 1));
  hidden("read at the moment the terms began", read(NOW - HOUR, SEC - 3600));
  shown("read 1 ms after the terms began", read(NOW - HOUR + 1, SEC - 3600));
  hidden("read before the terms began", read(NOW - HOUR, SEC - 1800));
  const left = (seconds: number): Over => ({ terms: { asOf: SEC - 60, validUntil: SEC + seconds, items: [item()] } });
  shown("360 seconds left", left(360));
  hidden("359 seconds left", left(359));
});

test("the amount in the 402, each at its edge", () => {
  const costs = (amount: string, over: Over = {}): Over => ({ probe: { probedAtMs: NOW - HOUR, mark: mark({}, amount) }, ...over });
  hidden("1 unit under the lowest order", costs("499999"));
  shown("the lowest order", costs("500000"));
  shown("the highest order", costs("2000000"));
  hidden("1 unit over the highest order", costs("2000001"));
  const offers = [{ network: "eip155:8453", asset: USDC, amount: "9000000" }, { network: "eip155:8453", asset: USDC, amount: "700000" }];
  shown("one of two offers fits", { probe: { probedAtMs: NOW - HOUR, mark: mark({ offers }) } });
  const elsewhere = (o: Record<string, string>): Over => ({ probe: { probedAtMs: NOW - HOUR, mark: mark({ offers: [{ network: "eip155:8453", asset: USDC, amount: "700000", ...o }] }) } });
  hidden("another token", elsewhere({ asset: `0x${"1".repeat(40)}` }));
  hidden("another network", elsewhere({ network: "eip155:42220" }));
});

test("the offer on record: Base, USDC, one hour", () => {
  shown("a token in mixed case", { items: [item({ offers: [offer({ token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" })] })] });
  hidden("another network", { items: [item({ offers: [offer({ network: "eip155:42220" })] })] });
  hidden("another token", { items: [item({ offers: [offer({ token: `0x${"1".repeat(40)}` })] })] });
  hidden("another reclaim time", { items: [item({ offers: [offer({ payerCanReclaimAfterSecondsMax: 3601 })] })] });
  hidden("a range that is not in base units", { items: [item({ offers: [offer({ orderMin: "0.5" })] })] });
  hidden("no offer", { items: [item({ offers: [] })] });
  shown("a call that asks for Base", { askedNetwork: "base" });
  hidden("a call that asks for another network", { askedNetwork: "eip155:42220" });
});

test("the verdict of the origin", () => {
  const costs = (amount: string): Over => ({ trust: "UNKNOWN", probe: { probedAtMs: NOW - HOUR, mark: mark({}, amount) } });
  assert.equal(run(costs("1000000"))?.orderMaxUsdc, "1.00");
  hidden("UNKNOWN, 1 unit over 1 USDC", costs("1000001"));
  shown("WARN keeps the full range", { trust: "WARN", probe: { probedAtMs: NOW - HOUR, mark: mark({}, "2000000") } });
  hidden("BLOCK", { trust: "BLOCK" });
  hidden("not read", { trust: null });
  hidden("UNKNOWN, and the lowest order is over 1 USDC", { ...costs("1500000"), items: [item({ offers: [offer({ orderMin: "1500000" })] })] });
  assert.equal(run({ trust: "UNKNOWN", items: [item({ offers: [offer({ orderMax: "800000" })] })] })?.orderMaxUsdc, "0.80");
});

test("required keys: shown whole or not at all", () => {
  const ok = (k: string[]) => assert.deepEqual(run({ items: [item({ requiredKeys: k })] })?.requiredKeys, k);
  const no = (k: string[]) => assert.equal(run({ items: [item({ requiredKeys: k })] }), null, JSON.stringify(k));
  ok(["k".repeat(40)]);
  no(["k".repeat(41)]);
  ok(Array.from({ length: 10 }, (_, i) => `k${i}`));
  no(Array.from({ length: 11 }, (_, i) => `k${i}`));
  const joined = (n: number) => ["a".repeat(40), "b".repeat(40), "c".repeat(n - 84)];
  assert.equal(joined(120).join(", ").length, 120);
  ok(joined(120));
  no(joined(121));
  for (const k of ["", "a b", "a\nb", "a\"", "a,b", "<b>", "é"]) no([k]);
  no([]);
  assert.equal(displayableKeys(["a.b_c-D9"]), true);
});

test("usdcText", () => {
  for (const [units, text] of [[0n, "0.00"], [1n, "0.000001"], [500_000n, "0.50"], [1_000_000n, "1.00"], [1_234_500n, "1.2345"], [12_000_000n, "12.00"]] as const) {
    assert.equal(usdcText(units), text);
  }
});
