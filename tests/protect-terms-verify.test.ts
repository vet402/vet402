import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { jcsSerialize } from "@/lib/signing/jcs";
import { PROTECT_SELLER_TERMS_TYPE, parseProtectSellerTerms } from "@/lib/protect-terms/parse";
import { BASE_USDC_ADDRESS } from "@/lib/chain/config";

const TOKEN = BASE_USDC_ADDRESS.toLowerCase();
const NOW = 1_700_000_000;

function setPub(pub: ReturnType<typeof generateKeyPairSync>["publicKey"]) {
  const der = pub.export({ format: "der", type: "spki" }) as Buffer;
  process.env.PROTECT_REGISTRY_SNAPSHOT_PUBLIC_KEY = `0x${der.subarray(der.length - 32).toString("hex")}`;
}

function signedBody(
  privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"],
  over: Record<string, unknown> = {},
) {
  const body = {
    type: PROTECT_SELLER_TERMS_TYPE,
    environment: "mainnet",
    as_of: NOW,
    valid_until: NOW + 1200,
    accepting_new: true,
    items: [
      {
        origin: "https://seller.example",
        method: "GET",
        path: "/api",
        declaration_hash: `0x${"a".repeat(64)}`,
        required_keys: ["price", "symbol"],
        status: "active",
        terms_since: NOW - 100,
        offers: [
          {
            network: "eip155:8453",
            token: TOKEN,
            order_min: "500000",
            order_max: "2000000",
            fee_bps: 100,
            fee_min: "10000",
            payer_can_reclaim_after_seconds_max: 3600,
          },
        ],
      },
    ],
    ...over,
  };
  const sig = edSign(null, Buffer.from(jcsSerialize(body), "utf8"), privateKey).toString("hex");
  return { ...body, signature: `0x${sig}` };
}

test("verify: valid signed payload parses", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  setPub(publicKey);
  const parsed = parseProtectSellerTerms(signedBody(privateKey), NOW);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.terms.items.length, 1);
  assert.equal(parsed.terms.items[0]?.requiredKeys.join(","), "price,symbol");
});

test("verify: bad signature is rejected", () => {
  const a = generateKeyPairSync("ed25519");
  const b = generateKeyPairSync("ed25519");
  setPub(a.publicKey);
  const payload = signedBody(a.privateKey);
  payload.signature = signedBody(b.privateKey).signature;
  assert.equal(parseProtectSellerTerms(payload, NOW).ok, false);
});

test("verify: wrong type and testnet environment", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  setPub(publicKey);
  assert.equal(parseProtectSellerTerms(signedBody(privateKey, { type: "other.v1" }), NOW).ok, false);
  assert.equal(parseProtectSellerTerms(signedBody(privateKey, { environment: "testnet" }), NOW).ok, false);
});

test("verify: expired valid_until", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  setPub(publicKey);
  assert.equal(parseProtectSellerTerms(signedBody(privateKey, { valid_until: NOW - 1 }), NOW).ok, false);
});

test("verify: path wildcards and empty required_keys", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  setPub(publicKey);
  const item = signedBody(privateKey).items[0] as Record<string, unknown>;
  assert.equal(
    parseProtectSellerTerms(
      signedBody(privateKey, { items: [{ ...item, path: "/v1/*" }] }),
      NOW,
    ).ok,
    false,
  );
  assert.equal(
    parseProtectSellerTerms(
      signedBody(privateKey, { items: [{ ...item, required_keys: [] }] }),
      NOW,
    ).ok,
    false,
  );
});

test("verify: duplicate network+token offers collapse", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  setPub(publicKey);
  const item = signedBody(privateKey).items[0] as Record<string, unknown>;
  const offers = (item.offers as object[]).concat(item.offers as object[]);
  const parsed = parseProtectSellerTerms(signedBody(privateKey, { items: [{ ...item, offers }] }), NOW);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.terms.items[0]?.offers.length, 1);
  assert.ok((parsed.dropped.offer_duplicate ?? 0) >= 1);
});

test("verify: accepting_new false with items is rejected", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  setPub(publicKey);
  assert.equal(parseProtectSellerTerms(signedBody(privateKey, { accepting_new: false }), NOW).ok, false);
});

test("verify: key name over 40 chars is dropped", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  setPub(publicKey);
  const item = signedBody(privateKey).items[0] as Record<string, unknown>;
  const long = `${"k".repeat(41)}`;
  assert.equal(
    parseProtectSellerTerms(signedBody(privateKey, { items: [{ ...item, required_keys: [long] }] }), NOW).ok,
    false,
  );
});

test("verify: as_of outside 300s is rejected", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  setPub(publicKey);
  const parsed = parseProtectSellerTerms(
    signedBody(privateKey, { as_of: NOW + 301, valid_until: NOW + 301 + 1200 }),
    NOW,
  );
  assert.equal(parsed.ok, false);
  if (parsed.ok) return;
  assert.equal(parsed.reason, "as_of_skew");
});

test("verify: valid_until must be as_of plus 1200", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  setPub(publicKey);
  const parsed = parseProtectSellerTerms(signedBody(privateKey, { valid_until: NOW + 1201 }), NOW);
  assert.equal(parsed.ok, false);
  if (parsed.ok) return;
  assert.equal(parsed.reason, "valid_until");
});

test("verify: duplicate origin method path keeps the first reclaim", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  setPub(publicKey);
  const item = signedBody(privateKey).items[0] as Record<string, unknown>;
  const offer = (item.offers as Record<string, unknown>[])[0];
  const second = {
    ...item,
    offers: [{ ...offer, payer_can_reclaim_after_seconds_max: 60 }],
  };
  const parsed = parseProtectSellerTerms(signedBody(privateKey, { items: [item, second] }), NOW);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.terms.items.length, 1);
  assert.equal(parsed.terms.items[0]?.offers[0]?.payerCanReclaimAfterSecondsMax, 3600);
  assert.ok((parsed.dropped.item_duplicate ?? 0) >= 1);
});
