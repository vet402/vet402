import "./_fresh-guard.mjs";
import assert from "node:assert/strict";
import { describe, it, test } from "node:test";
import { OUTCOME_SENTENCE, purchasePage } from "../dist/purchase-sheet/page.js";
import { purchaseSheet } from "../dist/purchase-sheet/sheet.js";

const T = 1_800_000_000_000;
const A = (c) => `0x${c.repeat(40)}`;
const H = (c) => `0x${c.repeat(64)}`;
const full = () => ({
  offer: { url: "https://shop.example/v1/q?a=1", method: "GET", network: "eip155:8453", asset: A("a"), pay_to: A("b"), amount: "1000", at_ms: T },
  decision: { url: "https://shop.example/v1/q?a=1", method: "GET", network: "eip155:8453", verdict: "ALLOW", as_of_ms: T + 1_000, signature: "valid" },
  approval: { network: "eip155:8453", asset: A("a"), pay_to: A("b"), max_amount: "1000", tx: H("c"), at_ms: T + 2_000, signature: "valid" },
  payment: { network: "eip155:8453", tx: H("c"), asset: A("a"), from: A("d"), to: A("b"), amount: "1000", at_ms: T + 3_000, final: true },
  answer: { status: 200, sha256: "e".repeat(64), bytes: 12, at_ms: T + 4_000 },
  delivery_proof: { url: "https://shop.example/v1/q?a=1", tx: H("c"), body_sha256: "e".repeat(64), at_ms: T + 4_000, signature: "valid" },
  refund: { network: "eip155:8453", tx: H("f"), asset: A("a"), from: A("b"), to: A("d"), amount: "1000", at_ms: T + 9_000, final: true },
});
const edit = (part, patch, base = full()) => ({ ...base, [part]: typeof patch === "object" && patch !== null ? { ...base[part], ...patch } : patch });
const page = (input, notes) => {
  const r = purchasePage(input, notes);
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.html;
};
const sheet = (input) => purchaseSheet(input).sheet;
const plain = (html) => html.replace(/<style>[\s\S]*?<\/style>/, "").replace(/<[^>]*>/g, "\n").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
const outcomeIn = (html) => plain(html.match(/<p id="outcome">([\s\S]*?)<\/p>/)[1]);
const amount = (html, title) => html.match(new RegExp(`<dt>${title}</dt><dd>([^<]*)`))[1];
const part = (html, id) => plain(html.match(new RegExp(`<section id="${id}">([\\s\\S]*?)</section>`))[1]);

const TAGS = new Set(["html", "head", "meta", "title", "style", "body", "main", "section", "h1", "h2", "p", "dl", "dt", "dd", "ul", "li", "pre", "code", "a", "details", "summary"]);
const ATTRS = new Set(["lang", "charset", "http-equiv", "content", "name", "id", "class", "href", "rel"]);
/** Reads the page the way a browser does: text has no "<", and a tag holds only quoted attributes. */
function assertSafeHtml(html) {
  const css = html.match(/<style>([\s\S]*?)<\/style>/)[1];
  assert.doesNotMatch(css, /@import|url\(|<|expression/i);
  const rest = html.replace(/^<!DOCTYPE html>/, "").replace(css, "").replace(/<(\/?)([a-z][a-z0-9]*)((?:\s+[a-z-]+="[^"<>]*")*)>/g, (_, close, tag, attrs) => {
    assert.ok(TAGS.has(tag), tag);
    assert.ok(!close || attrs === "");
    for (const [, name, v] of attrs.matchAll(/\s([a-z-]+)="([^"]*)"/g)) {
      assert.ok(ATTRS.has(name), name);
      if (name === "href") assert.match(v, /^https:\/\//);
    }
    return "";
  });
  assert.doesNotMatch(rest, /[<>"']|&(?!#\d+;)/);
  assert.doesNotMatch(rest, /(?!\n)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
}

describe("purchasePage outcomes", () => {
  const none = { ...full(), refund: "none" };
  const cases = [
    ["refunded", full()],
    ["partly_refunded", edit("refund", { amount: "1" })],
    ["delivered", none],
    ["paid_not_delivered", edit("answer", { status: 500 }, none)],
    ["paid_answer_unknown", { ...none, answer: null }],
    ["not_proven", { ...none, payment: null }],
    ["contradicts", edit("payment", { amount: "1001" })],
  ];
  for (const [name, input] of cases) {
    it(name, () => {
      const s = sheet(input);
      const html = page(input);
      assert.equal(outcomeIn(html), OUTCOME_SENTENCE[s.outcome]);
      for (const [title, units] of [["Paid", s.paid_units], ["Came back", s.returned_units], ["Kept by the shop", s.kept_by_shop_units]]) assert.equal(amount(html, title), units === null ? "Not known" : `${units} units`, title);
      assertSafeHtml(html);
    });
  }

  it("only the signed price present: not proven and unknown amounts are not written as 0", () => {
    const input = {
      offer: full().offer,
      decision: null,
      approval: null,
      payment: null,
      answer: null,
      delivery_proof: null,
      refund: null,
    };
    const s = sheet(input);
    const html = page(input);
    assert.equal(s.outcome, "not_proven");
    assert.equal(outcomeIn(html), OUTCOME_SENTENCE.not_proven);
    for (const title of ["Paid", "Came back", "Kept by the shop"]) assert.equal(amount(html, title), "Not known");
    for (const id of ["decision", "approval", "payment", "answer", "delivery_proof", "refund"]) assert.match(part(html, id), /No record/);
  });
});

test("text from a shop stays text", () => {
  const url = "https://ex\u0430mple.test/</pre><script>alert(1)</script>?q='\u202e\u200b\u{e0041}&amp;=1";
  const input = edit("offer", { url, asset: '"><img/src=x>' }, edit("decision", { verdict: "<b>ALLOW</b>&lt;", url }));
  const html = page(input, ["<i>\u202e\u2066\u0000\u2028\ud800", "javascript:alert(1)", "constructor", "payment_not_found"]);
  assertSafeHtml(html);
  const said = plain(html);
  for (const want of ["<b>ALLOW</b>&lt;", '"><img/src=x>', "<i>\\u{202e}\\u{2066}\\u{0}\\u{2028}\\u{d800}", "javascript:alert(1)", "constructor", "The chain has no successful payment of this purchase"]) assert.ok(said.includes(want), want);
  const records = JSON.parse(plain(html.match(/<pre>([\s\S]*?)<\/pre>/)[1]));
  assert.equal(records.offer.url, url, "the records on the page parse back to what was compared");
  assert.equal(records.decision.verdict, input.decision.verdict);
  assert.ok(html.includes(`<dd>${purchaseSheet(records).sheet.sheet_sha256}</dd>`));
  assert.match(html, /\(host xn--exmple-4nf\.test\)/, "a look-alike letter in the host shows");
  assert.doesNotMatch(html, /href="https:\/\/(?!shop\.example)/);
  assert.ok(html.includes("content=\"default-src 'none'; style-src 'unsafe-inline'\""));
});

test("amounts are exact, and only a known USDC is called USDC", () => {
  const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
  const of = (units, network = "eip155:8453") => {
    const input = { ...full(), approval: null, refund: null };
    for (const one of ["offer", "payment"]) Object.assign(input[one], { asset: USDC, amount: units, network });
    input.decision.network = network;
    return page(input);
  };
  for (const [units, want] of [["1", "0.000001"], ["999999", "0.999999"], ["1000000", "1"], ["1500000", "1.5"], ["12345678901234567890123", "12345678901234567.890123"]]) {
    assert.equal(amount(of(units), "Paid"), `${want} USDC`);
    assert.ok(part(of(units), "offer").includes(`${want} USDC (${units} units)`));
  }
  assert.equal(amount(of("1000000", "eip155:1"), "Paid"), "1000000 units");
});

test("what differs, what was not checked and a late date are said", () => {
  assert.match(page(edit("answer", { at_ms: 8_640_000_000_000_000 })), /\+275760-09-13 00:00:00 UTC/);
  const html = page(edit("payment", { amount: "1001" }, edit("decision", { signature: "not_checked", as_of_ms: 1 }, edit("answer", { at_ms: Number.MAX_SAFE_INTEGER }, { ...full(), refund: "none" }))));
  assert.match(part(html, "payment"), /^\s*Payment on the chain\s+Does not agree: amount\./);
  assert.match(part(html, "decision"), /Not checked in full[\s\S]*Compared: URL, method, network, time\.[\s\S]*1970-01-01 00:00:00\.001 UTC/);
  assert.match(part(html, "answer"), /9007199254740991 ms/);
  assert.match(part(html, "refund"), /None found/);
  assert.match(part(html, "decision"), /Signature\s+Not checked/);
  const open = page(edit("payment", { final: false }, edit("answer", { bytes: null }, edit("approval", { signature: "invalid" }))));
  assert.match(part(open, "payment"), /Final on the chain\s+No/);
  assert.match(part(open, "answer"), /Size in bytes\s+Not known/);
  assert.match(part(open, "approval"), /Does not agree: signature\.[\s\S]*Signature\s+Not valid/);
  assert.match(part(html, "offer"), /2027-01-15 08:00:00 UTC/);
  assert.match(part(page({ ...full(), refund: null }), "refund"), /No record/);
});

test("2000 random pages: stable, no external reads, full ids", () => {
  let seed = 11;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  const pick = (list) => list[rnd(list.length)];
  const PARTS = Object.keys(full());
  for (let i = 0; i < 2_000; i++) {
    const one = full();
    for (let k = rnd(4); k > 0; k--) {
      const part = pick(PARTS);
      if (part !== "offer" && rnd(3) === 0) { one[part] = part === "refund" && rnd(2) ? "none" : null; continue; }
      if (typeof one[part] !== "object" || one[part] === null) continue;
      const field = pick(Object.keys(one[part]));
      const other = { amount: ["1", "999", "1001"], max_amount: ["0", "5000"], final: [false], signature: ["invalid", "not_checked"], status: [404, 204], at_ms: [T - 90_000, T + 90_000], as_of_ms: [T + 90_000], tx: [H("1"), H("c")], from: [A("1")], to: [A("1")] }[field];
      if (other) one[part][field] = pick(other);
    }
    const a = purchasePage(one);
    const b = purchasePage(one);
    const sh = purchaseSheet(one);
    assert.equal(a.ok, sh.ok, i);
    if (!a.ok) continue;
    assert.equal(a.html, b.html);
    assertSafeHtml(a.html);
    for (const part of PARTS) {
      const body = one[part];
      if (body === null || body === "none") continue;
      for (const [k, v] of Object.entries(body)) {
        if (k === "at_ms" || k === "as_of_ms" || k === "status" || k === "bytes" || k === "final") continue;
        if (k !== "signature") assert.ok(a.html.includes(String(v)), `${part}.${k}`);
      }
    }
    if (sh.ok) assert.ok(a.html.includes(sh.sheet.sheet_sha256));
  }
});

test("the values shown are the ones that were compared, and the input stays as it was", () => {
  const input = full();
  let reads = 0;
  Object.defineProperty(input.payment, "amount", { enumerable: true, configurable: true, get: () => (reads++ === 0 ? "1000" : "7") });
  const html = page({ ...input, refund: "none" });
  assert.equal(reads, 1);
  assert.equal(amount(html, "Paid"), "1000 units");
  const json = JSON.parse(plain(html.match(/<pre>([\s\S]*?)<\/pre>/)[1]));
  assert.ok(html.includes(sheet(json).sheet_sha256), "the JSON on the page gives the hash on the page");
  const before = structuredClone(full());
  purchasePage(before);
  assert.deepEqual(before, full());
  Object.defineProperty(input.payment, "amount", { enumerable: true, get() { throw new Error("secret"); } });
  for (const bad of [input, null, undefined, "x", () => 1, { ...full(), extra: () => 1 }]) assert.deepEqual(purchasePage(bad), { ok: false, problems: ["input"] });
  assert.deepEqual(purchasePage({ ...full(), offer: null }), { ok: false, problems: ["offer"] });
});

test("a URL is shown as it was compared, and is a link only when it is plain", () => {
  const shown = (url) => part(page({ ...edit("offer", { url }), decision: null, delivery_proof: null }), "offer");
  const raw = (url) => page({ ...edit("offer", { url }), decision: null, delivery_proof: null });
  for (const url of ["https://shop.example", "https://shop.example:443/v1", "https://shop.example/a/../b", "https://SHOP.example/A?b=%zz&c=1"]) {
    assert.ok(raw(url).includes(`<a href="${url.replace("&", "&#38;")}" rel="noreferrer noopener">${url.replace("&", "&#38;")}</a>`), url);
  }
  for (const [url, host] of [["https://shop.example@evil.test/pay", "evil.test"], ["https://:pw@evil.test/pay", "evil.test"], ["https://shop.example/caf\u00e9", "shop.example"]]) {
    assert.ok(shown(url).includes(`${url} (host ${host})`), url);
    assert.doesNotMatch(raw(url), /<a /);
  }
  assert.deepEqual(purchasePage(edit("offer", { url: "https://example.com:99999/x" })), { ok: false, problems: ["offer.url"] });
});

test("the page does not claim a check it did not make", () => {
  const html = purchasePage(edit("decision", { signature: "not_checked" }), ["payment_not_looked_up"]).html;
  assert.match(part(html, "check"), /did not read the chain, and it did not check signatures or finality/);
  assert.match(html, /was not looked up on the chain/);
});
