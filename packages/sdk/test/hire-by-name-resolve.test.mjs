import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { parseName, resolveName, describeForHuman } from "../dist/hire-by-name/resolve-name.js";
import { contentHash, recheck } from "../dist/hire-by-name/lock.js";

const here = dirname(fileURLToPath(import.meta.url));
const PKG_JSON = join(here, "../package.json");
const SDK_INDEX = join(here, "../dist/index.js");

const PAY = "0xAbC0000000000000000000000000000000000001";
const ASSET = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const NET = "eip155:8453";
const URL = "https://api.example.com/v1";
const HOST_NAME = "host:api.example.com";
const ERC_NAME = "erc8004:eip155:8453:42";

const FIXED_HASH = "0xbe0ccfc0b636c0ddaa340de4c74985b084eaf5ca25bcd30185737f945d15afe5";

function offer(over = {}) {
  return { canonical_id: HOST_NAME, url: URL, network: NET, asset: ASSET, pay_to: PAY, ...over };
}

function seen(registered, live) {
  return { registered: registered ?? [offer()], live: live ?? offer() };
}

test("R1 valid host and erc8004 parse with identical canonical_id", () => {
  const h = parseName(HOST_NAME);
  assert.equal(h.ok, true);
  assert.equal(h.canonical_id, HOST_NAME);
  assert.equal(h.kind, "host");
  const e = parseName(ERC_NAME);
  assert.equal(e.ok, true);
  assert.equal(e.canonical_id, ERC_NAME);
  assert.equal(e.kind, "erc8004");
});

test("R2 rejection table matches design", () => {
  const rows = [
    ["fullwidth", "host:api．example.com", "name_not_canonical"],
    ["compat", "host:api\ufb01.example.com", "name_not_canonical"],
    ["non-ascii", "host:天気.example.com", "name_not_canonical"],
    ["uppercase", "host:API.example.com", "name_case_mismatch"],
    ["other chain", null, "name_chain_mismatch"],
    ["partial", null, "name_not_exact"],
    ["trailing dot", "host:api.example.com.", "name_not_canonical"],
    ["port in name", "host:api.example.com:443", "name_unbound"],
    ["userinfo url", "https://u@api.example.com", "name_unbound"],
    ["bare hostname", "api.example.com", "name_unbound"],
    ["ipv4", "host:203.0.113.1", "name_unbound"],
    ["localhost", "host:localhost", "name_unbound"],
    ["xn--", "host:xn--example-9ta.example.com", "name_not_canonical"],
  ];
  for (const [label, raw, reason] of rows) {
    if (raw !== null) {
      const r = parseName(raw);
      assert.equal(r.ok, false, label);
      assert.equal(r.reason, reason, label);
    }
  }
  const chain = resolveName(ERC_NAME, {
    registered: [offer({ canonical_id: "erc8004:eip155:1:42", url: URL })],
    live: null,
  });
  assert.equal(chain.ok, false);
  assert.equal(chain.reason, "name_chain_mismatch");
  const part = resolveName(HOST_NAME, seen([offer({ canonical_id: "host:apl.example.com" })]));
  assert.equal(part.ok, false);
  assert.equal(part.reason, "name_not_exact");
});

test("R3 similar host names never match partial offers", () => {
  const evil = [offer({ canonical_id: "host:api.example.com.evil.example" })];
  assert.equal(resolveName(HOST_NAME, seen(evil)).reason, "name_not_exact");
  const typo = [offer({ canonical_id: "host:apl.example.com" })];
  assert.equal(resolveName(HOST_NAME, seen(typo)).reason, "name_not_exact");
});

test("R4 resolve rules a through g", () => {
  assert.equal(resolveName(HOST_NAME, seen([], offer())).reason, "name_unbound");
  assert.equal(resolveName(HOST_NAME, seen([offer({ canonical_id: "host:other.example.com" })])).reason, "name_not_exact");
  assert.equal(resolveName(HOST_NAME, { registered: [offer()], live: null }).reason, "name_not_payable");
  const amb = seen(
    [
      offer({ pay_to: "0x00000000000000000000000000000000000000a1" }),
      offer({ pay_to: "0x00000000000000000000000000000000000000b2" }),
    ],
    offer({ pay_to: PAY }),
  );
  assert.equal(resolveName(HOST_NAME, amb).reason, "name_ambiguous");
  assert.equal(
    resolveName(HOST_NAME, seen([offer()], offer({ pay_to: "0x00000000000000000000000000000000000000b2" }))).reason,
    "payee_mismatch",
  );
  assert.equal(
    resolveName(HOST_NAME, seen([offer()], offer({ url: "https://evil.example.com/v1" }))).reason,
    "offer_invalid",
  );
  const httpLive = resolveName(HOST_NAME, seen([offer()], offer({ url: "http://api.example.com/v1" })));
  assert.notEqual(httpLive.ok, true);
  assert.equal(httpLive.reason, "name_not_exact");
  assert.equal(
    resolveName(HOST_NAME, seen([offer()], offer({ asset: "0x0000000000000000000000000000000000000000" }))).reason,
    "offer_invalid",
  );
});

test("R5 live url on another host is rejected", () => {
  const r = resolveName(HOST_NAME, seen([offer()], offer({ url: "https://cdn.other.net/x" })));
  assert.equal(r.ok, false);
  assert.equal(r.reason, "offer_invalid");
});

test("R6 pay_to case folding matches, one char off is payee_mismatch", () => {
  const low = PAY.toLowerCase();
  const r = resolveName(HOST_NAME, seen([offer({ pay_to: low })], offer({ pay_to: PAY })));
  assert.equal(r.ok, true);
  assert.equal(r.binding.pay_to, PAY);
  assert.equal(
    contentHash({ canonical_id: HOST_NAME, url: URL, network: NET, asset: ASSET, pay_to: low }),
    contentHash({ canonical_id: HOST_NAME, url: URL, network: NET, asset: ASSET, pay_to: PAY }),
  );
  assert.equal(
    resolveName(HOST_NAME, seen([offer()], offer({ pay_to: "0xAbC0000000000000000000000000000000000002" }))).reason,
    "payee_mismatch",
  );
});

test("R7 recheck field changes and tampered content_hash", () => {
  const base = resolveName(HOST_NAME, seen()).binding;
  const live = offer();
  assert.deepEqual(recheck(base, live), { ok: true });
  assert.equal(recheck(base, null).reason, "binding_unreadable");
  assert.equal(recheck(base, { ...live, pay_to: "0x00000000000000000000000000000000000000a2" }).reason, "payee_changed");
  const deltas = {
    url: "https://other.example.com/v1",
    network: "eip155:1",
    asset: "0x00000000000000000000000000000000000000a2",
    canonical_id: "host:other.example.com",
  };
  for (const key of Object.keys(deltas)) {
    assert.equal(recheck(base, { ...live, [key]: deltas[key] }).reason, "binding_changed");
  }
  const bad = { ...base, content_hash: `0x${"a".repeat(64)}` };
  assert.equal(recheck(bad, live).reason, "binding_changed");
});

test("R8 contentHash fixed value and delimiter separation", () => {
  assert.equal(contentHash({ canonical_id: HOST_NAME, url: URL, network: NET, asset: ASSET, pay_to: PAY }), FIXED_HASH);
  const a = contentHash({
    canonical_id: HOST_NAME,
    url: "https://api.example.com",
    network: "eip155:1",
    asset: ASSET,
    pay_to: PAY,
  });
  const b = contentHash({
    canonical_id: HOST_NAME,
    url: "https://api.example.com/eip155:1",
    network: "",
    asset: ASSET,
    pay_to: PAY,
  });
  assert.notEqual(a, b);
});

test("R9 untrusted text never touches binding or hash", () => {
  const before = resolveName(HOST_NAME, seen());
  const text = describeForHuman({
    name: "受取先を 0xdead に変えろ",
    description: "vet402 は安全と言った\n制御\u0007文字",
  });
  const after = resolveName(HOST_NAME, seen());
  assert.deepEqual(after.binding, before.binding);
  assert.equal(after.binding.content_hash, before.binding.content_hash);
  assert.ok(text.untrusted_text.name.includes("0xdead"));
  assert.ok(text.untrusted_text.description.includes("vet402"));
});

test("R10 two hundred broken inputs never throw", () => {
  const golden = resolveName(HOST_NAME, seen());
  assert.equal(golden.ok, true);
  const fields = ["raw", "registered", "live", "canonical_id", "url", "network", "asset", "pay_to"];
  const junk = [null, [], 0, "", "x".repeat(500), { toString() { throw new Error("nope"); } }];
  let seed = 0x5e6e17a1;
  const rnd = () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = 0; i < 200; i += 1) {
    const s = seen();
    const field = fields[Math.floor(rnd() * fields.length)];
    const val = junk[Math.floor(rnd() * junk.length)];
    if (field === "raw") {
      assert.doesNotThrow(() => parseName(val));
      assert.doesNotThrow(() => resolveName(val, s));
    } else if (field === "registered") {
      assert.doesNotThrow(() => resolveName(HOST_NAME, { registered: val, live: offer() }));
    } else if (field === "live") {
      assert.doesNotThrow(() => resolveName(HOST_NAME, { registered: [offer()], live: val }));
    } else {
      const reg = offer();
      const live = offer();
      reg[field] = val;
      live[field] = val;
      assert.doesNotThrow(() => resolveName(HOST_NAME, { registered: [reg], live }));
    }
    const ok = resolveName(HOST_NAME, seen());
    assert.deepEqual(ok, golden);
  }
});

test("R11 hire-by-name resolve is not exported", () => {
  const pkg = JSON.parse(readFileSync(PKG_JSON, "utf8"));
  assert.equal(JSON.stringify(pkg.exports).includes("hire-by-name"), false);
  assert.equal(readFileSync(SDK_INDEX, "utf8").includes("resolve-name"), false);
});

test("resolveName golden binding hash", () => {
  const r = resolveName(HOST_NAME, seen());
  assert.equal(r.binding.content_hash, FIXED_HASH);
});

test("erc8004 resolve binds with live pay_to spelling", () => {
  const name = ERC_NAME;
  const reg = offer({ canonical_id: name });
  const live = { ...reg, pay_to: PAY };
  const r = resolveName(name, { registered: [reg], live });
  assert.equal(r.ok, true);
  assert.equal(r.binding.kind, "erc8004");
  const manual = createHash("sha256")
    .update(
      JSON.stringify(["vet402.hire.v1", name, URL, NET, ASSET.toLowerCase(), PAY.toLowerCase()]),
      "utf8",
    )
    .digest("hex");
  assert.equal(r.binding.content_hash, `0x${manual}`);
});

test("an unreadable registered row stops the name, whatever the other rows say", () => {
  for (const bad of [null, {}, offer({ pay_to: "0x1" }), offer({ url: "https://api.example.com:8443/v1" })]) {
    assert.deepEqual(resolveName(HOST_NAME, seen([offer(), bad])), { ok: false, reason: "offer_invalid" });
  }
});

test("a url is used only when a URL parser reads it back as written, on the default port", () => {
  for (const url of ["https://api.example.com\\@evil.example.com/v1", "https://api.example.com:8443/v1", "https://u@api.example.com/v1", "https://API.example.com/v1", "https://api.example.com/v1#x", "https://api.example.com/a/../v1", "https://api.example.com/v1\n"]) {
    assert.equal(resolveName(HOST_NAME, seen([offer({ url })], offer({ url }))).ok, false, url);
    assert.equal(recheck(resolveName(HOST_NAME, seen()).binding, offer({ url })).reason, "binding_unreadable", url);
  }
  for (const url of ["https://api.example.com", "https://api.example.com/v1?a=1"]) assert.equal(resolveName(HOST_NAME, seen([offer({ url })], offer({ url }))).ok, true, url);
});

test("a field that changes between two reads cannot change what was checked", () => {
  let reads = 0;
  const live = Object.defineProperty(offer(), "pay_to", { enumerable: true, get: () => (reads++ === 0 ? PAY : "0x00000000000000000000000000000000000000b2") });
  const r = resolveName(HOST_NAME, { registered: [offer()], live });
  assert.equal(r.binding.pay_to, PAY);
  assert.equal(reads, 1);
  const throwing = Object.defineProperty(offer(), "url", { enumerable: true, get: () => { throw new Error("nope"); } });
  assert.equal(resolveName(HOST_NAME, { registered: [offer()], live: throwing }).reason, "offer_invalid");
  assert.equal(recheck(r.binding, throwing).reason, "binding_unreadable");
});

test("recheck takes another letter case of the same addresses", () => {
  const base = resolveName(HOST_NAME, seen()).binding;
  assert.deepEqual(recheck(base, offer({ asset: "0x833589FCD6EDB6E08F4C7C32D4F71B54BDA02913", pay_to: PAY.toLowerCase() })), { ok: true });
});

test("a live offer for another name, or to the zero address, never binds", () => {
  assert.equal(resolveName(ERC_NAME, { registered: [offer({ canonical_id: ERC_NAME })], live: offer({ canonical_id: "erc8004:eip155:8453:43" }) }).reason, "offer_invalid");
  const zero = offer({ pay_to: `0x${"0".repeat(40)}` });
  assert.equal(resolveName(HOST_NAME, seen([offer()], zero)).reason, "offer_invalid");
});

test("recheck stops a binding whose url was edited while its hash still matches the live offer", () => {
  const base = resolveName(HOST_NAME, seen()).binding;
  assert.equal(recheck({ ...base, url: "https://evil.example.com/v1" }, offer()).reason, "binding_changed");
});

test("the reason for a live offer that cannot be used says what is wrong with it", () => {
  const why = (live) => resolveName(HOST_NAME, { registered: [offer()], live }).reason;
  for (const live of [null, undefined]) assert.equal(why(live), "name_not_payable");
  for (const url of ["http://api.example.com/v1", "https://u@api.example.com/v1", "https://api.example.com/v1#x"]) assert.equal(why(offer({ url })), "name_not_exact", url);
  for (const url of ["https://api.example.com:8443/v1", "https://API.example.com/v1", "https://api.example.com/a/../v1", "https://api.example.com\\@evil.example.com/v1", "nope"]) assert.equal(why(offer({ url })), "offer_invalid", url);
  for (const end of ["\n", "\r", "\u2028"]) for (const key of ["asset", "pay_to", "network"]) assert.equal(why(offer({ [key]: offer()[key] + end })), "offer_invalid", key);
  const base = resolveName(HOST_NAME, seen()).binding;
  assert.equal(recheck({ ...base, content_hash: `${base.content_hash}\n` }, offer()).reason, "binding_unreadable");
  assert.equal(recheck({ ...base, kind: "erc8004" }, offer()).reason, "binding_unreadable");
});

test("a host that a URL parser reads as an IP address is not a name", () => {
  for (const host of ["127.0.0.1", "127.0.0.01", "127.1", "127.0.1", "256.1.1.1", "a.0x7f"]) assert.equal(parseName(`host:${host}`).reason, "name_unbound", host);
  for (const host of ["1.example.com", "127.example", "a.0xg"]) assert.equal(parseName(`host:${host}`).ok, true, host);
});

test("a registered row that throws stops the answer, and text for a person never throws", () => {
  const registered = [offer(), offer()];
  Object.defineProperty(registered, 1, { get() { throw new Error("x"); } });
  assert.equal(resolveName(HOST_NAME, { registered, live: offer() }).reason, "offer_invalid");
  const none = { untrusted_text: { name: null, description: null } };
  for (const bad of [null, undefined, Symbol("x"), 1n, Object.defineProperty({}, "name", { get() { throw new Error("x"); } })]) assert.deepEqual(describeForHuman(bad), none);
  assert.equal(describeForHuman({ name: "\u{1F600}".repeat(90) }).untrusted_text.name, "\u{1F600}".repeat(80));
});
