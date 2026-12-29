// The vet402-protect note on an L0 row: what is kept, from which side of the 402, and that nothing else changes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { probeEndpoint, type ProbeOptions, type ProbeResult, type ProbeTarget } from "@/lib/observatory/l0-probe";
import { protectMarkOf, readProtectMark } from "@/lib/protect-terms/l0-mark";

const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const PAY_TO = "0x52e29e0d2aa49bfbfc548c0a9f2196f4aa51f3ea";
const HASH = `0x${"Ab".repeat(32)}`;
const ORIGIN = "https://shop.example.com";

type Json = Record<string, unknown>;
const capture = (over: Json = {}): Json => ({ scheme: "auth-capture", network: "eip155:8453", amount: "500000", asset: USDC, payTo: PAY_TO, ...over });
const exact = (over: Json = {}): Json => ({ ...capture(), scheme: "exact", amount: "3000", ...over });
const extension = (over: Json = {}): Json => ({ "vet402-protect": { message: { origin: ORIGIN, declarationHash: HASH, ...over }, signature: "0x00" } });
const doc = (accepts: Json[], extensions: Json | undefined = extension()): Json => ({ x402Version: 2, accepts, ...(extensions ? { extensions } : {}) });
const b64 = (d: unknown): string => Buffer.from(JSON.stringify(d)).toString("base64");

const target = (over: Partial<ProbeTarget> = {}): ProbeTarget => ({
  resourceUrl: `${ORIGIN}/price`, method: "GET", payTo: PAY_TO, network: "eip155:8453", priceAmount: "500000", priceAsset: USDC, ...over,
});
const probe = (header: Json | null, body: string, options: ProbeOptions = {}, t: ProbeTarget = target()): Promise<ProbeResult> =>
  probeEndpoint(t, {
    ...options,
    fetchImpl: async () => new Response(body, { status: 402, headers: { "content-type": "application/json", ...(header ? { "payment-required": b64(header) } : {}) } }),
  });
const markOf = (r: ProbeResult): unknown => r.rawResponseMeta?.protect;

const WANT = { offers: [{ network: "eip155:8453", asset: USDC.toLowerCase(), amount: "500000" }], origin: ORIGIN, declaration_hash: HASH.toLowerCase() };

test("header only: the note holds the auth-capture offers, the origin and the declaration hash", async () => {
  assert.deepEqual(markOf(await probe(doc([exact(), capture()]), "{}")), WANT);
});

test("body only: the note comes from the body, and a v1 body is read too", async () => {
  assert.deepEqual(markOf(await probe(null, JSON.stringify(doc([capture()])))), WANT);
  const v1 = { ...doc([{ ...capture({ network: "base", maxAmountRequired: "500000" }), amount: undefined }]), x402Version: 1 };
  assert.deepEqual(markOf(await probe(null, JSON.stringify(v1))), WANT);
});

test("header and body differ: the header is used, also when only the body has the extension", async () => {
  const other = doc([capture({ amount: "700000" })], extension({ origin: "https://other.example.com" }));
  assert.deepEqual(markOf(await probe(doc([capture()]), JSON.stringify(other))), WANT);
  const r = await probe({ x402Version: 2, accepts: [capture()] }, JSON.stringify(other));
  assert.equal(r.dialect, "both");
  assert.equal(markOf(r), undefined);
});

test("a header without a usable accept: the body is used, as for the verdict", async () => {
  assert.deepEqual(markOf(await probe(doc([]), JSON.stringify(doc([capture()])))), WANT);
});

test("at most 4 offers are kept, and exact offers are not", () => {
  const amounts = ["500000", "600000", "700000", "800000", "900000"];
  const mark = protectMarkOf(doc([exact(), ...amounts.map((amount) => capture({ amount }))]));
  assert.deepEqual(mark?.offers.map((o) => o.amount), amounts.slice(0, 4));
});

test("no note when a part is missing or not of the expected form", async () => {
  const bad: Record<string, unknown> = {
    "no extension": { x402Version: 2, accepts: [capture()] },
    "exact only": doc([exact()]),
    "extension without message": doc([capture()], { "vet402-protect": {} }),
    "extensions is a list": { ...doc([capture()]), extensions: [extension()] },
    "short hash": doc([capture()], extension({ declarationHash: "0xab" })),
    "hash is a number": doc([capture()], extension({ declarationHash: 1 })),
    "http origin": doc([capture()], extension({ origin: "http://shop.example.com" })),
    "origin with a path": doc([capture()], extension({ origin: `${ORIGIN}/x` })),
    "origin with a port": doc([capture()], extension({ origin: `${ORIGIN}:8443` })),
    "origin with user info": doc([capture()], extension({ origin: "https://a@shop.example.com" })),
    "upper-case origin": doc([capture()], extension({ origin: "https://Shop.example.com" })),
    "amount with a point": doc([capture({ amount: "0.5" })]),
    "one bad row next to a good one": doc([capture(), capture({ amount: "-1" })]),
    "asset is not an address": doc([capture({ asset: "USDC" })]),
    "network without a namespace": doc([capture({ network: "somewhere" })]),
  };
  for (const [name, d] of Object.entries(bad)) {
    assert.equal(protectMarkOf(d), null, name);
    assert.equal(markOf(await probe(d as Json, "{}")), undefined, name);
  }
  for (const d of [null, undefined, "x", 1, []]) assert.equal(protectMarkOf(d), null);
});

test("a stored note reads back as it was written, and a changed one does not", () => {
  const mark = protectMarkOf(doc([capture()]));
  assert.deepEqual(readProtectMark(JSON.parse(JSON.stringify(mark))), WANT);
  for (const bad of [null, "x", {}, { ...WANT, offers: [] }, { ...WANT, offers: "x" }, { ...WANT, origin: "x" }, { ...WANT, declaration_hash: "x" }]) {
    assert.equal(readProtectMark(bad), null);
  }
});

test("the note changes no other field of the probe, for a pass and for each fail that compares terms", async () => {
  const strip = (r: ProbeResult) => {
    const { protect: _p, ...meta } = r.rawResponseMeta ?? {};
    void _p;
    return { ...r, latencyMs: 0, rawResponseMeta: meta };
  };
  const plain = { x402Version: 2, accepts: [capture()] };
  const targets = { pass: target(), price_mismatch: target({ priceAmount: "1" }), metadata_mismatch: target({ payTo: `0x${"1".repeat(40)}` }) };
  for (const [name, t] of Object.entries(targets)) {
    const without = await probe(plain, "{}", {}, t);
    const withNote = await probe(doc([capture()]), "{}", {}, t);
    assert.equal(without.failReason ?? without.verdict, name);
    assert.deepEqual(markOf(withNote), WANT);
    assert.equal(JSON.stringify(strip(withNote)), JSON.stringify(strip(without)), name);
  }
});

test("a note that cannot be built leaves the probe as it was", async () => {
  let called = 0;
  const thrown = await probe(doc([capture()]), "{}", { protectMark: () => { called++; throw new Error("boom"); } });
  assert.equal(called, 1);
  assert.equal(thrown.verdict, "pass");
  assert.equal("protect" in (thrown.rawResponseMeta ?? {}), false);
});

test("a 402 without the extension is not read a second time", async () => {
  let called = 0;
  await probe({ x402Version: 2, accepts: [capture()] }, "{}", { protectMark: () => { called++; return null; } });
  assert.equal(called, 0);
});
