// 売り手が頼んだ測り直しで送った要求の記録（2026-12-09・seller-request-as-sent.ts）。
// 記録する行の条件・支払いの値が 1 バイトも入らないこと・公開面がキーを読まないこと・売り手へ渡す文の形を固定する。
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  formatSellerRequestAsSent,
  isPaymentOrSecretHeaderName,
  SELLER_REQUEST_AS_SENT_KEY,
  sellerRequestAsSentMeta,
  sellerRequestAsSentOf,
  sideBySideQuery,
} from "@/lib/observatory/seller-request-as-sent";
import { clientDefaultHeaders } from "@/lib/observatory/request-as-sent";

const PAY_VALUE = "eyJ4NDAyVmVyc2lvbiI6Miwic2lnbmF0dXJlIjoiMHhkZWFkYmVlZiJ9";
const URL_SENT = "https://edge.example.com/route/1?addr=0xf39fd6e51aad88f6f4ce6bbfcb3678f9cf0c731&limit=5&q=a%20b";

const base = {
  sellerRequest: {} as { requestedBy?: "seller" | "vet402" },
  userAgentKind: "vet402",
  method: "GET",
  url: URL_SENT,
  headers: { accept: "application/json", "user-agent": "vet402-l1/1.0", "PAYMENT-SIGNATURE": PAY_VALUE } as Record<string, string>,
  paymentHeaderName: "PAYMENT-SIGNATURE",
  paymentHeaderValue: PAY_VALUE,
};

test("売り手の申し込み（requestedBy 省略・seller）の行だけ、送った URL とヘッダーをそのまま残す", () => {
  for (const sellerRequest of [{}, { requestedBy: "seller" as const }]) {
    const m = sellerRequestAsSentMeta({ ...base, sellerRequest });
    assert.ok(m.sellerRequestAsSent);
    assert.equal(m.sellerRequestAsSent.url, URL_SENT);
    assert.equal(m.sellerRequestAsSent.method, "GET");
    assert.deepEqual(m.sellerRequestAsSent.headers, [
      { name: "accept", value: "application/json" },
      { name: "user-agent", value: "vet402-l1/1.0" },
    ]);
    assert.deepEqual(m.sellerRequestAsSent.omittedHeaderNames, ["payment-signature"]);
  }
});

test("通常の購入・vet402 自身の買い直し・盲検・標本の UA の行は何も足さない", () => {
  assert.deepEqual(sellerRequestAsSentMeta({ ...base, sellerRequest: undefined }), {});
  assert.deepEqual(sellerRequestAsSentMeta({ ...base, sellerRequest: null }), {});
  assert.deepEqual(sellerRequestAsSentMeta({ ...base, sellerRequest: { requestedBy: "vet402" } }), {});
  assert.deepEqual(sellerRequestAsSentMeta({ ...base, sellerRequest: { requestedBy: "exchange" } }), {});
  assert.deepEqual(sellerRequestAsSentMeta({ ...base, userAgentKind: "blind" }), {});
  assert.deepEqual(sellerRequestAsSentMeta({ ...base, userAgentKind: "browser_like" }), {});
});

test("支払い・認可の値は大文字小文字・別名・名前の言い換えでも 1 バイトも入らない", () => {
  const variants: Record<string, string> = {
    "X-PAYMENT": PAY_VALUE,
    "x-payment": PAY_VALUE,
    "Payment-Signature": PAY_VALUE,
    Authorization: `Payment ${PAY_VALUE}`,
    "proxy-authorization": "Basic c2VjcmV0",
    Cookie: "sid=secret",
    "X-Api-Key": "sk_live_secret",
    "X-Payment-Token": "tok_secret",
    "x-seller-chosen-credential": "cred_secret",
    // 名前が無害でも値に支払いの値を含めば落とす。
    "x-trace": `trace ${PAY_VALUE}`,
  };
  const m = sellerRequestAsSentMeta({
    ...base,
    headers: { accept: "application/json", "user-agent": "vet402-l1/1.0", ...variants },
    paymentHeaderName: "x-seller-chosen-credential",
  });
  const json = JSON.stringify(m);
  for (const secret of [PAY_VALUE, "c2VjcmV0", "sid=secret", "sk_live_secret", "tok_secret", "cred_secret", "0xdeadbeef"]) {
    assert.equal(json.includes(secret), false, `leaked ${secret}`);
  }
  assert.deepEqual(m.sellerRequestAsSent!.headers.map((h) => h.name), ["accept", "user-agent"]);
  assert.ok(m.sellerRequestAsSent!.omittedHeaderNames.includes("x-payment"));
  assert.ok(m.sellerRequestAsSent!.omittedHeaderNames.includes("x-trace"));
});

test("URL に支払いの値が載っていたら記録ごと残さない", () => {
  assert.deepEqual(sellerRequestAsSentMeta({ ...base, url: `${URL_SENT}&p=${PAY_VALUE}` }), {});
});

test("Accept-Payment は値が支払いでないので残す・名前の判定", () => {
  assert.equal(isPaymentOrSecretHeaderName("accept-payment"), false);
  assert.equal(isPaymentOrSecretHeaderName("Accept-Payment"), false);
  assert.equal(isPaymentOrSecretHeaderName("PAYMENT-SIGNATURE"), true);
  assert.equal(isPaymentOrSecretHeaderName("content-type"), false);
  assert.equal(isPaymentOrSecretHeaderName("whatever", "WhatEver"), true);
});

test("読む側も支払いの名前を二重に外す", () => {
  const r = sellerRequestAsSentOf({
    v: 1,
    method: "GET",
    url: URL_SENT,
    headers: [
      { name: "accept", value: "application/json" },
      { name: "X-PAYMENT", value: PAY_VALUE },
    ],
    omittedHeaderNames: [],
  });
  assert.ok(r);
  assert.equal(JSON.stringify(r).includes(PAY_VALUE), false);
  assert.equal(sellerRequestAsSentOf({ v: 2 }), null);
});

test("売り手へ渡す文: URL・ヘッダー一覧・時刻・tx・掲載との並べ。支払いの値は無い", () => {
  const rec = sellerRequestAsSentMeta(base).sellerRequestAsSent;
  const out = formatSellerRequestAsSent(
    {
      purchaseId: "00000000-0000-4000-8000-000000000001",
      attemptedAt: new Date("2026-12-09T01:02:03Z"),
      status: "settled",
      network: "eip155:8453",
      txHash: "0xabc",
      blind: false,
      sellerRequestId: "kristo-1206",
      userAgentKind: "vet402",
      record: rec,
    },
    {
      request: { id: "kristo-1206", sellerDomain: "example.com", url: "https://edge.example.com/route/1?addr=__VET402_BASE_PAYER__&limit=10", method: "GET", network: "eip155:8453", payTo: "0x87aB362fEF2106d24762289410a18e7c42304C68" },
      listedUrl: "https://edge.example.com/route/1?addr=0xf39fd6e51aad88f6f4ce6bbfcb3678f9cf0c731&limit=10",
      listedMethod: "GET",
    },
    clientDefaultHeaders,
  );
  assert.equal(out.ok, true);
  if (!out.ok) return;
  assert.ok(out.text.includes(`GET ${URL_SENT}`));
  assert.ok(out.text.includes("2026-12-09T01:02:03.000Z"));
  assert.ok(out.text.includes("Transaction:  0xabc"));
  assert.ok(out.text.includes("  user-agent: vet402-l1/1.0"));
  assert.ok(out.text.includes("Left out: payment-signature"));
  assert.ok(out.text.includes("limit | 10 | 5 | no"));
  assert.ok(out.text.includes("q | (absent) | a b | no"));
  assert.ok(out.text.includes("Origin and path: same"));
  assert.ok(out.text.includes("accept-encoding:"));
  assert.equal(out.text.includes(PAY_VALUE), false);
  assert.equal(/\b(we|our|us)\b/i.test(out.text), false, "subject is vet402, not we/our/us");
});

test("記録の無い行・盲検・vet402 自身の買い直しは断る", () => {
  const row = {
    purchaseId: "p",
    attemptedAt: new Date(),
    status: "settled",
    network: null,
    txHash: null,
    blind: false,
    sellerRequestId: "x",
    userAgentKind: "browser_like",
    record: null,
  };
  const listing = { request: null, listedUrl: "https://a.example/", listedMethod: "GET" };
  const a = formatSellerRequestAsSent(row, listing, clientDefaultHeaders);
  assert.equal(a.ok, false);
  assert.equal(!a.ok && a.reason, "not_recorded");
  const b = formatSellerRequestAsSent({ ...row, blind: true }, listing, clientDefaultHeaders);
  assert.equal(!b.ok && b.reason, "blind_purchase");
  const c = formatSellerRequestAsSent(
    { ...row, record: sellerRequestAsSentMeta(base).sellerRequestAsSent },
    { ...listing, request: { id: "x", sellerDomain: "a", url: "https://a.example/", method: "GET", network: "eip155:8453", payTo: "0x0", requestedBy: "vet402" } },
    clientDefaultHeaders,
  );
  assert.equal(!c.ok && c.reason, "not_seller_asked");
});

test("掲載とのクエリの並べは名前の順に、片側だけの名前も出す", () => {
  assert.deepEqual(sideBySideQuery("https://a.example/p?x=1", "https://a.example/p?x=1&y=2"), [
    { name: "x", listed: "1", sent: "1", same: true },
    { name: "y", listed: null, sent: "2", same: false },
  ]);
});

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|js|mjs|md|mdx|json)$/.test(name)) out.push(p);
  }
  return out;
}

test("sellerRequestAsSent を読むのはランナー・記録の規則・運営者の道具だけ（export・bundle・API・頁は読まない）", () => {
  assert.equal(SELLER_REQUEST_AS_SENT_KEY, "sellerRequestAsSent");
  const allowed = new Set(["src/lib/observatory/seller-request-as-sent.ts", "src/lib/observatory/l1-runner.ts"]);
  const hits = [...walk("src"), ...walk("public")].filter(
    (f) => readFileSync(f, "utf8").includes(SELLER_REQUEST_AS_SENT_KEY) && !allowed.has(f),
  );
  assert.deepEqual(hits, []);
  // ランナーは関数経由で書くだけ（キー名の文字列で読まない）。
  const runner = readFileSync("src/lib/observatory/l1-runner.ts", "utf8");
  assert.ok(runner.includes("sellerRequestAsSentMeta("));
  // 公開の書き出し（export・bundle）は raw_response_meta を丸ごと選ばない。
  for (const f of [
    "src/lib/observatory/ledger-export.ts",
    "src/lib/observatory/evidence-pack.ts",
    "src/lib/observatory/delivery-export.ts",
    "src/lib/observatory/l0-export.ts",
  ]) {
    const s = readFileSync(f, "utf8");
    assert.equal(/raw_response_meta\s*(AS\b|,|\n)/.test(s), false, `${f} selects raw_response_meta whole`);
    assert.equal(/rawResponseMeta\s*:\s*x402L1Purchases\.rawResponseMeta\b/.test(s), false, `${f} selects rawResponseMeta whole`);
  }
});
