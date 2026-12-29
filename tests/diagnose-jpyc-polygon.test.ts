// JPYC と Polygon の diagnose（L0 相当の 402 読取）。鍵なし・購入なし。
import assert from "node:assert/strict";
import test from "node:test";
import { JPYC_TOKEN, pinnedAssetFor, quoteAtomic, usdAtomic } from "@/lib/diagnose/assets";
import { checkLabel } from "@/lib/diagnose/copy";
import {
  PURCHASE_NOTE_JPYC,
  PURCHASE_NOTE_POLYGON,
  UNSUPPORTED_ASSET_REASON,
  judgeChallenge,
  type JudgeInput,
} from "@/lib/diagnose/judge";
import { publicEnglishFaults } from "@/lib/diagnose/copy";

const NOW = new Date("2026-11-12T00:00:00.000Z");
const SELLER = "https://seller.example/paid";
const PAY = "0x1111111111111111111111111111111111111111";
const POLY_USDC = "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359";
const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

function challenge(accepts: unknown[]): string {
  return JSON.stringify({ x402Version: 2, resource: { url: SELLER }, accepts });
}

function accept(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { scheme: "exact", network: "eip155:8453", amount: "1000", asset: BASE_USDC, payTo: PAY, ...over };
}

function judge(body: string, over: Partial<JudgeInput> = {}) {
  return judgeChallenge({
    requestedUrl: SELLER,
    method: "GET",
    httpStatus: 402,
    headers: new Headers(),
    bodyText: body,
    now: NOW,
    catalog: { listed: false, check_url: null },
    ...over,
  });
}

function one(body: ReturnType<typeof judge>, id: string): string | undefined {
  return body.checks.find((c) => c.id === id)?.status;
}

test("pinned JPYC on Polygon, Kaia, Ethereum, and Avalanche", () => {
  for (const network of ["eip155:137", "eip155:8217", "eip155:1", "eip155:43114"]) {
    const pin = pinnedAssetFor(network, JPYC_TOKEN);
    assert.equal(pin?.kind, "jpyc", network);
    assert.equal(pin?.decimals, 18, network);
    assert.equal(pin?.purchasable, false, network);
  }
});

test("JPYC quote_atomic does not pass through usdAtomic", () => {
  const amount = "1000000000000000000";
  const pin = pinnedAssetFor("eip155:137", JPYC_TOKEN)!;
  assert.equal(quoteAtomic(amount, pin), amount);
  assert.notEqual(usdAtomic(amount, 18), amount);
});

test("Polygon JPYC 402: asset pass, quoted in JPYC atomic units, no purchase", () => {
  const body = judge(
    challenge([
      accept({
        network: "eip155:137",
        asset: JPYC_TOKEN,
        amount: "500000000000000000",
      }),
    ]),
  );
  assert.equal(one(body, "asset_usdc"), "pass");
  assert.equal(body.checks.find((c) => c.id === "asset_usdc")?.label, checkLabel("asset_usdc"));
  assert.equal(one(body, "network_caip2"), "pass");
  assert.equal(body.recommended_accept, null);
  assert.equal(body.verdict, "WARN");
  assert.deepEqual(body.reason_codes, [UNSUPPORTED_ASSET_REASON]);
  assert.equal(body.quoted_accept?.asset_kind, "jpyc");
  assert.equal(body.quoted_accept?.quote_atomic, "500000000000000000");
  assert.equal(body.quoted_accept?.amount, "500000000000000000");
  assert.equal(body.purchase_note, PURCHASE_NOTE_JPYC);
  assert.deepEqual(publicEnglishFaults(body.purchase_note ?? ""), []);
});

test("Kaia JPYC 402: same pinned token and display rules", () => {
  const body = judge(
    challenge([
      accept({
        network: "eip155:8217",
        asset: JPYC_TOKEN,
        amount: "25000000000000000",
      }),
    ]),
  );
  assert.equal(one(body, "asset_usdc"), "pass");
  assert.equal(one(body, "network_caip2"), "pass");
  assert.equal(body.recommended_accept, null);
  assert.equal(body.verdict, "WARN");
  assert.deepEqual(body.reason_codes, [UNSUPPORTED_ASSET_REASON]);
  assert.equal(body.quoted_accept?.quote_atomic, "25000000000000000");
  assert.equal(body.purchase_note, PURCHASE_NOTE_JPYC);
});

test("Polygon native USDC 402: asset pass, diagnose does not treat as payable", () => {
  const body = judge(
    challenge([
      accept({
        network: "eip155:137",
        asset: POLY_USDC,
        amount: "2000000",
      }),
    ]),
  );
  assert.equal(one(body, "asset_usdc"), "pass");
  assert.equal(body.recommended_accept, null);
  assert.equal(body.verdict, "WARN");
  assert.deepEqual(body.reason_codes, [UNSUPPORTED_ASSET_REASON]);
  assert.equal(body.quoted_accept?.quote_atomic, "2000000");
  assert.equal(body.purchase_note, PURCHASE_NOTE_POLYGON);
});

test("Base USDC clean 402 is unchanged for asset_usdc and recommended_accept", () => {
  const body = judge(challenge([accept({ maxTimeoutSeconds: 60, extra: { name: "USD Coin", version: "2" } })]));
  assert.equal(one(body, "asset_usdc"), "pass");
  assert.equal(body.verdict, "ALLOW");
  assert.equal(body.recommended_accept?.usd_atomic, "1000");
  assert.equal(body.recommended_accept?.amount, "1000");
  assert.equal(body.purchase_note, null);
  assert.equal(body.quoted_accept?.quote_atomic, "1000");
});

test("unknown asset on Base is still warn and fail verdict via no payable accept", () => {
  const body = judge(challenge([accept({ asset: "0x00000000000000000000000000000000000000ab" })]));
  assert.equal(one(body, "asset_usdc"), "warn");
  assert.equal(body.recommended_accept, null);
  assert.equal(body.quoted_accept, null);
});