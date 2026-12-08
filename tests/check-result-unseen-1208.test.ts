// ============================================================
// 2026-12-08.1: /check の delivery に result_unseen を足す（足すだけの欄）。ホームの貼り付け欄の「今の率」は
// delivered / (paid_attempts − result_unseen)。署名つきの既存の欄は変えない。
// - 署名（Vet402-Signature・docs/response-signatures.md の手順）は足した欄を含めて検証できる
// - 足す前の形の本文も、その本文の署名で検証できる（既存の検証者は壊れない）
// - 公開の判定の記録（toPublicJudgment・日ごとに固定する形）には新しい欄が入らない
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, createPublicKey, verify as edVerify } from "node:crypto";
import { jcsSerialize } from "@/lib/signing/jcs";
import {
  getResponseSigningJwks,
  parseVet402SignatureHeader,
  resetResponseSigningCacheForTests,
  signedJson,
  verifyResponseSignature,
} from "@/lib/signing/response-signature";
import { checkSellerOutput } from "@/lib/mcp/schemas";
import { currentDeliveredRate } from "@/lib/find/current-delivered-rate";
import { l1TimelineOf, type PurchaseInput } from "@/lib/decision/seller-facts";

function installKey(): void {
  const { privateKey } = generateKeyPairSync("ed25519");
  process.env.VET402_RESPONSE_SIGNING_KEY = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
  delete process.env.VET402_RESPONSE_SIGNING_PREVIOUS_PUBLIC_JWK;
  delete process.env.VET402_RESPONSE_SIGNING_VALID_FROM;
  resetResponseSigningCacheForTests();
}

/** docs/response-signatures.md の手順だけで確かめる（vet402 のコードの verify を使わない）。 */
function verifyByPublicProcedure(header: string, path: string, bodyText: string, jwks: { keys: Record<string, unknown>[] }): boolean {
  const h = parseVet402SignatureHeader(header);
  if (!h) return false;
  const jwk = jwks.keys.find((k) => k.kid === h.keyid);
  if (!jwk) return false;
  const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: String(jwk.x) }, format: "jwk" });
  const bytes = Buffer.from(jcsSerialize({ v: 1, path, signedAt: h.signed_at, body: JSON.parse(bodyText) }), "utf8");
  return edVerify(null, bytes, key, Buffer.from(h.sig, "base64url"));
}

const PATH = "/api/v1/check?url=https%3A%2F%2Fseller.example%2Fapi";
const BEFORE = {
  recommendation: "WARN",
  delivery: { paid_attempts: 10, delivered: 4, settled_not_delivered: 2, last_attempt_at: "2026-12-08T00:00:00Z", window_days: 30 },
};
const AFTER = { ...BEFORE, delivery: { ...BEFORE.delivery, result_unseen: 4 } };

test("署名: delivery.result_unseen を足した本文は、公開の手順でも vet402 の検証でも通る", async () => {
  installKey();
  const res = signedJson(new Request(`https://vet402.com${PATH}`), AFTER);
  const hdr = res.headers.get("Vet402-Signature");
  assert.ok(hdr);
  const text = await res.text();
  const jwks = getResponseSigningJwks() as unknown as { keys: Record<string, unknown>[] };
  assert.ok(verifyByPublicProcedure(hdr, PATH, text, jwks));
  assert.ok(verifyResponseSignature(hdr, PATH, JSON.parse(text), getResponseSigningJwks()));
  // 足した欄も署名に入っている（書き換えると通らない）。
  const tampered = text.replace('"result_unseen":4', '"result_unseen":0');
  assert.notEqual(tampered, text);
  assert.equal(verifyByPublicProcedure(hdr, PATH, tampered, jwks), false);
});

test("署名: 足す前の形の本文も、その署名で通る（既存の欄・検証の手順は変えていない）", async () => {
  installKey();
  const res = signedJson(new Request(`https://vet402.com${PATH}`), BEFORE);
  const hdr = res.headers.get("Vet402-Signature")!;
  const text = await res.text();
  const jwks = getResponseSigningJwks() as unknown as { keys: Record<string, unknown>[] };
  assert.ok(verifyByPublicProcedure(hdr, PATH, text, jwks));
  for (const k of Object.keys(BEFORE.delivery)) assert.equal((AFTER.delivery as Record<string, unknown>)[k], (BEFORE.delivery as Record<string, unknown>)[k], k);
});

test("MCP の出力の形: delivery は result_unseen を持つ（strict）", () => {
  const shape = checkSellerOutput.shape.delivery.unwrap().shape;
  assert.ok("result_unseen" in shape);
  for (const k of ["paid_attempts", "delivered", "settled_not_delivered", "last_attempt_at", "window_days"]) assert.ok(k in shape, k);
});

test("ホームの貼り付け欄: 今の率は見届けていない払いを分母から外す", () => {
  assert.equal(currentDeliveredRate(AFTER), 4 / 6);
  assert.equal(currentDeliveredRate(BEFORE), 4 / 10, "result_unseen の無い古い本文は今までどおり");
  assert.equal(currentDeliveredRate({ delivery: { paid_attempts: 3, delivered: 0, result_unseen: 3 } }), null, "判定できる払いが無ければ率を出さない");
});

test("判定の並び: n_paid_result_unseen は窓の中の全部（最後の配達の前も数える）", () => {
  const now = Date.parse("2026-12-08T12:00:00Z");
  const row = (at: string, http: number | null, payloadNonEmpty: boolean | null = null): PurchaseInput => ({
    attemptedAt: at,
    status: "settled",
    latencyMs: 100,
    httpStatusPaid: http,
    payloadNonEmpty,
    l2Schema: null,
    txHash: `0x${at.replace(/\D/g, "").padStart(64, "0")}`,
    network: "eip155:8453",
  });
  const t = l1TimelineOf(
    {
      purchases: [row("2026-12-08T10:00:00Z", 200, true), row("2026-12-08T09:00:00Z", 202), row("2026-12-08T08:00:00Z", null), row("2026-12-08T11:00:00Z", 202)],
      declaredSchema: null,
      method: "GET",
      declaredInput: null,
    } as never,
    now,
  );
  assert.equal(t.n_paid_result_unseen, 3);
  assert.equal(t.n_paid_result_unseen_since_delivery, 1);
});

test("画面の側の併記: 2026-12-08.1 の固定した文のあとに 2026-12-08.2 の 1 文を足す（規則の文は変えない）", async () => {
  const { withAsyncResultNote, ASYNC_RESULT_SCREEN_NOTE } = await import("@/lib/decision/async-result-note");
  const { explainReasons } = await import("@/lib/decision/reason-explain");
  const { REASON_TEXT } = await import("@/lib/decision/reason-text");
  const { ASYNC_RESULT_COUNTED_SINCE_MS } = await import("@/lib/decision/rules-version");
  const fixed = REASON_TEXT.l1_paid_result_unseen!;
  assert.match(fixed, /does not fetch later/, "固定した文は 2026-12-08.1 のまま");
  assert.equal(withAsyncResultNote("l1_paid_result_unseen", fixed, ASYNC_RESULT_COUNTED_SINCE_MS - 1), fixed);
  assert.equal(withAsyncResultNote("l1_paid_result_unseen", fixed, ASYNC_RESULT_COUNTED_SINCE_MS), `${fixed} ${ASYNC_RESULT_SCREEN_NOTE}`);
  assert.equal(withAsyncResultNote("l1_stale", "x", ASYNC_RESULT_COUNTED_SINCE_MS), "x");
  const [r] = explainReasons({ codes: ["l1_paid_result_unseen"], role: "payer", basis: null, observatoryId: "o", verifiedTerms: null, l2: null, l2PurchaseId: null });
  assert.ok(r!.text.endsWith(ASYNC_RESULT_SCREEN_NOTE));
  assert.doesNotMatch(ASYNC_RESULT_SCREEN_NOTE, /;|\b(we|our|us)\b/i);
});
