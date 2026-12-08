// POST /api/v1/after-pay・MCP check_after_payment・buildAfterPay。
// ネットワークへ出さない。チェーンは payment-proof の読み手に偽物の RPC を差し、掲載と delivery は固定具で渡す。
// 固定具の 3 件は本番の公開 API（2026-12-08 05:4x UTC）で読んだ vet402 自身の購入の値をそのまま写した:
//   POST /api/v1/payment-proof・GET /api/v1/resolve?q=<url>&method=GET・GET /api/v1/delivery/by-resource
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { pad } from "viem";
import { BASE_USDC } from "@/lib/observatory/x402-payer";
import { AFTER_PAY_KEYLESS_LIMIT } from "@/lib/api/keyless-limits";
import type { AfterPayDeps } from "@/lib/after-pay/check";
import type { EndpointRef } from "@/lib/resolve/lookup";
import type { BazaarDeliveryField } from "@/lib/delivery/bazaar-field";

delete process.env.DATABASE_URL;
process.env.PROXY_HEADER_SOURCE = "generic";

const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const VET402_PAYER = "0xc9c7b38c0942914fc8ea12063bc92dcd3b581670";

type RealCase = {
  url: string;
  tx: `0x${string}`;
  block: bigint;
  payTo: string;
  amount: bigint;
  observatoryId: string;
  lastAt: string;
};

// 本番の公開 API から写した 3 件（vet402 自身の購入・Base）。
const REAL: RealCase[] = [
  {
    url: "https://latam-opportunity-engine-production.up.railway.app/search",
    tx: "0x491afe42e6a4bf020dbe2c4b949b859ed8118627ed5e71bac65b81cb4f4b7709",
    block: 67380782n,
    payTo: "0xc20ac50a7165f1ece4d1bba62567540c20359fe3",
    amount: 10_000n,
    observatoryId: "d050e22d-7879-4156-9582-4cdb611a836d",
    lastAt: "2026-12-07T18:02:04.623Z",
  },
  {
    url: "https://date-firme.dev-box.ro/v1/search",
    tx: "0x1e0c4464f8613480585dda6ec9d8d64b20efe6af6d380e7bd7a60ddabe2a4ea1",
    block: 67380740n,
    payTo: "0x67a9c68d8342e30ee7c81af270cb87ac48c2a9dd",
    amount: 2_000n,
    observatoryId: "da150e31-8517-454f-8ea0-983e1bcc73f8",
    lastAt: "2026-12-07T18:02:01.077Z",
  },
  {
    url: "https://coinsbridge.online/v1/validate/phone",
    tx: "0x16a72044a90b467766b0a08aea76802060b386baaa4c5d47383aaadee42c462c",
    block: 67380721n,
    payTo: "0x041844775d4411aa971da034b30ff15db9fb2ee6",
    amount: 2_000n,
    observatoryId: "01311d0e-b5c7-4fc8-b13a-9d5238d0f086",
    lastAt: "2026-12-07T18:01:58.735Z",
  },
];

function topicAddress(addr: string): `0x${string}` {
  return pad(addr as `0x${string}`, { size: 32 });
}

function uintData(value: bigint): `0x${string}` {
  return `0x${value.toString(16).padStart(64, "0")}`;
}

type Receipt = {
  status: "success" | "reverted";
  blockNumber: bigint;
  logs: { address: string; topics: readonly `0x${string}`[]; data: `0x${string}` }[];
};

function transferReceipt(from: string, to: string, amount: bigint, block: bigint): Receipt {
  return {
    status: "success",
    blockNumber: block,
    logs: [{ address: BASE_USDC, topics: [TRANSFER_TOPIC, topicAddress(from), topicAddress(to)], data: uintData(amount) }],
  };
}

function evmClient(receipts: Map<string, Receipt>) {
  return {
    getChainId: async () => 8453,
    getBlockNumber: async () => 70_000_000n,
    getBlock: async () => ({ timestamp: 1_700_000_000n, number: 1n }),
    getTransactionReceipt: async ({ hash }: { hash: string }) => {
      const r = receipts.get(hash.toLowerCase());
      if (!r) {
        const err = new Error("missing");
        err.name = "TransactionReceiptNotFoundError";
        throw err;
      }
      return r;
    },
  };
}

function ref(url: string, payee: string | null, observatoryId = "00000000-0000-4000-8000-000000000000", method = "GET"): EndpointRef {
  return {
    endpoint_id: "e".repeat(64),
    resource_id: "r".repeat(64),
    observatory_id: observatoryId,
    canonical_url: url,
    method,
    payee_id: payee,
    catalog_status: "listed",
    first_seen: "2026-12-07 14:07:54.761+00",
    last_seen: "2026-12-08 04:06:04.995+00",
  };
}

function field(delivered: number, missed: number, observatoryId: string, lastAt: string | null): BazaarDeliveryField {
  return {
    paidAttempts30d: delivered + missed,
    delivered30d: delivered,
    settledNotDelivered30d: missed,
    deliveryRateLowerBps30d: delivered + missed > 0 ? 2065 : null,
    deliveryRateBand30d: "insufficient",
    lastAttemptAt30d: lastAt,
    lastDeliveredAt30d: delivered > 0 ? lastAt : null,
    recordUrl: `https://vet402.com/observatory/e/${observatoryId}`,
    network: "eip155:8453",
  };
}

type World = {
  receipts: Map<string, Receipt>;
  listings: Map<string, EndpointRef>;
  byTx: Map<string, EndpointRef>;
  byPayee: Map<string, EndpointRef[]>;
  delivery: Map<string, BazaarDeliveryField>;
};

function emptyWorld(): World {
  return { receipts: new Map(), listings: new Map(), byTx: new Map(), byPayee: new Map(), delivery: new Map() };
}

function realWorld(): World {
  const w = emptyWorld();
  for (const c of REAL) {
    w.receipts.set(c.tx, transferReceipt(VET402_PAYER, c.payTo, c.amount, c.block));
    const r = ref(c.url, `eip155:8453:${c.payTo}`, c.observatoryId);
    w.listings.set(c.url, r);
    w.byTx.set(c.tx, r);
    w.byPayee.set(`eip155:8453:${c.payTo}`, [r]);
    w.delivery.set(c.url, field(1, 0, c.observatoryId, c.lastAt));
  }
  return w;
}

async function depsOf(w: World, calls?: string[]): Promise<AfterPayDeps> {
  const { readPaymentProof } = await import("@/lib/payment-proof/handle");
  return {
    now: () => new Date("2026-12-08T06:00:00.000Z"),
    proof: (input) =>
      readPaymentProof(input, { now: () => new Date("2026-12-08T06:00:00.000Z"), readers: { evm: () => evmClient(w.receipts) as never } }),
    listingByUrl: async (url) => {
      calls?.push("url");
      return w.listings.get(url) ?? null;
    },
    listingByTx: async (tx) => {
      calls?.push("tx");
      return w.byTx.get(tx) ?? null;
    },
    listingsByPayee: async (id) => {
      calls?.push("payee");
      return w.byPayee.get(id) ?? [];
    },
    delivery: async (url) => {
      calls?.push("delivery");
      return w.delivery.get(url) ?? null;
    },
  };
}

async function check(w: World, input: { transaction: string; url?: string; payer?: string; network?: string }) {
  const { buildAfterPay } = await import("@/lib/after-pay/check");
  return buildAfterPay(
    { network: input.network ?? "eip155:8453", transaction: input.transaction, payer: input.payer ?? null, url: input.url ?? null, method: null },
    await depsOf(w),
  );
}

for (const c of REAL) {
  test(`本番の公開データの支払い ${c.tx.slice(0, 10)}: 払い先は掲載と一致し、vet402 の記録では届いている`, async () => {
    const w = realWorld();
    for (const withUrl of [true, false]) {
      const out = await check(w, { transaction: c.tx, url: withUrl ? c.url : undefined });
      assert.equal(out.type, "after_pay.v1");
      assert.equal(out.payment.status, "confirmed");
      assert.equal(out.payment.block, c.block.toString());
      assert.equal(out.payment.from, VET402_PAYER);
      assert.equal(out.payment.to, c.payTo);
      assert.equal(out.payment.amount, c.amount.toString());
      assert.equal(out.payee.status, "match");
      assert.equal(out.payee.listing?.url, c.url);
      assert.equal(out.payee.listing?.matched_by, withUrl ? "url" : "settlement_index");
      assert.equal(out.delivery.status, "delivered");
      assert.equal(out.delivery.delivered_30d, 1);
      assert.equal(out.delivery.settled_not_delivered_30d, 0);
      assert.equal(out.delivery.record_url, `https://vet402.com/observatory/e/${c.observatoryId}`);
      assert.deepEqual(out.refund_basis.grounds, []);
      assert.match(out.refund_basis.summary, new RegExp(`is the payTo the vet402 catalog lists for GET ${c.url.replace(/[.?/]/g, "\\$&")}`));
      assert.equal(/Request:/.test(out.refund_basis.summary), false, "no refund request without a ground");
    }
  });
}

test("索引に無い tx でも、受取先を掲げる掲載が 1 件なら payee_index で照合する", async () => {
  const w = realWorld();
  w.byTx.clear();
  const c = REAL[0]!;
  const out = await check(w, { transaction: c.tx });
  assert.equal(out.payee.status, "match");
  assert.equal(out.payee.listing?.matched_by, "payee_index");
  assert.equal(out.payee.listings_declaring_paid_to, 1);
  assert.equal(out.delivery.status, "delivered");
});

test("払い先が掲載と違う支払いは mismatch で、返金の根拠に paid_to_not_declared_pay_to が立つ", async () => {
  const w = emptyWorld();
  const url = "https://api.example.com/paid";
  const tx = `0x${"cd".repeat(32)}`;
  const declared = "0x2222222222222222222222222222222222222222";
  const elsewhere = "0x3333333333333333333333333333333333333333";
  w.receipts.set(tx, transferReceipt("0x1111111111111111111111111111111111111111", elsewhere, 5_000n, 10n));
  w.listings.set(url, ref(url, `eip155:8453:${declared}`));
  w.delivery.set(url, field(3, 0, "11111111-1111-4111-8111-111111111111", "2026-12-07T00:00:00.000Z"));
  const out = await check(w, { transaction: tx, url });
  assert.equal(out.payment.status, "confirmed");
  assert.equal(out.payee.status, "mismatch");
  assert.equal(out.payee.paid_to, elsewhere);
  assert.equal(out.payee.listing?.declared_pay_to, `eip155:8453:${declared}`);
  assert.deepEqual(out.refund_basis.grounds, ["paid_to_not_declared_pay_to"]);
  assert.match(out.refund_basis.summary, /lists eip155:8453:0x2222.* but this payment went to eip155:8453:0x3333/);
  assert.match(out.refund_basis.summary, /^Request: this payment went to an address the listing does not name/m);
});

test("掲載が別チェーンの受取先を宣言していれば、同じアドレスでも mismatch", async () => {
  const w = emptyWorld();
  const url = "https://api.example.com/chain";
  const tx = `0x${"ce".repeat(32)}`;
  const payee = "0x2222222222222222222222222222222222222222";
  w.receipts.set(tx, transferReceipt("0x1111111111111111111111111111111111111111", payee, 1n, 10n));
  w.listings.set(url, ref(url, `eip155:137:${payee}`));
  const out = await check(w, { transaction: tx, url });
  assert.equal(out.payee.status, "mismatch");
});

test("届けていない売り手（vet402 の記録で settled_not_delivered だけ）は not_delivered と根拠", async () => {
  // 件数の形は本番の sellers.json の行（agent402.tools/api/skill/crypto-dossier POST: paid 1・delivered 0・settled_not_delivered 1）を写した。
  const w = emptyWorld();
  const url = "https://agent402.tools/api/skill/crypto-dossier";
  const tx = `0x${"de".repeat(32)}`;
  const payee = "0x4444444444444444444444444444444444444444";
  w.receipts.set(tx, transferReceipt("0x1111111111111111111111111111111111111111", payee, 1_000n, 11n));
  w.listings.set(url, ref(url, `eip155:8453:${payee}`, "22222222-2222-4222-8222-222222222222", "POST"));
  w.delivery.set(url, field(0, 1, "22222222-2222-4222-8222-222222222222", "2026-12-06T00:00:00.000Z"));
  const out = await check(w, { transaction: tx, url });
  assert.equal(out.payee.status, "match");
  assert.equal(out.delivery.status, "not_delivered");
  assert.deepEqual(out.refund_basis.grounds, ["seller_not_delivering_in_vet402_record"]);
  assert.match(out.refund_basis.summary, /Delivered with a non-empty 2xx: 0\. Paid without that: 1\./);
  assert.match(out.refund_basis.summary, /^Request: vet402's own paid requests to this URL were settled without a usable response/m);
});

test("届けた回と届けなかった回が混ざる売り手は mixed", async () => {
  const w = emptyWorld();
  const url = "https://api.example.com/mixed";
  const tx = `0x${"df".repeat(32)}`;
  const payee = "0x5555555555555555555555555555555555555555";
  w.receipts.set(tx, transferReceipt("0x1111111111111111111111111111111111111111", payee, 1n, 12n));
  w.listings.set(url, ref(url, `eip155:8453:${payee}`));
  w.delivery.set(url, field(4, 2, "33333333-3333-4333-8333-333333333333", "2026-12-06T00:00:00.000Z"));
  const out = await check(w, { transaction: tx, url });
  assert.equal(out.delivery.status, "mixed");
  assert.deepEqual(out.refund_basis.grounds, ["seller_mixed_delivery_in_vet402_record"]);
});

test("vet402 が買っていない URL は no_paid_record（届いていないとは言わない）", async () => {
  const w = emptyWorld();
  const url = "https://api.example.com/never-bought";
  const tx = `0x${"e0".repeat(32)}`;
  const payee = "0x6666666666666666666666666666666666666666";
  w.receipts.set(tx, transferReceipt("0x1111111111111111111111111111111111111111", payee, 1n, 13n));
  w.listings.set(url, ref(url, `eip155:8453:${payee}`));
  const out = await check(w, { transaction: tx, url });
  assert.equal(out.payee.status, "match");
  assert.equal(out.delivery.status, "no_paid_record");
  assert.deepEqual(out.refund_basis.grounds, []);
});

test("知らない tx は not_found で、掲載も delivery も読まない", async () => {
  const w = realWorld();
  const calls: string[] = [];
  const { buildAfterPay } = await import("@/lib/after-pay/check");
  const out = await buildAfterPay(
    { network: "eip155:8453", transaction: `0x${"99".repeat(32)}`, payer: null, url: REAL[0]!.url, method: null },
    await depsOf(w, calls),
  );
  assert.equal(out.payment.status, "not_found");
  assert.equal(out.payment.found, false);
  assert.equal(out.payee.status, "not_checked");
  assert.equal(out.delivery.status, "not_checked");
  assert.deepEqual(out.refund_basis.grounds, ["payment_not_found"]);
  assert.match(out.refund_basis.summary, /was not found on eip155:8453\. There is no on-chain payment to refund\./);
  assert.deepEqual(calls, []);
});

test("payer を渡すと、その財布から出た送金が無い tx は payer_not_in_transaction", async () => {
  const w = realWorld();
  const out = await check(w, { transaction: REAL[0]!.tx, payer: "0x7777777777777777777777777777777777777777" });
  assert.equal(out.payment.status, "confirmed");
  assert.equal(out.payment.to, null);
  assert.equal(out.payee.status, "not_checked");
  assert.deepEqual(out.refund_basis.grounds, ["payer_not_in_transaction"]);
});

test("掲載に無い URL と受取先は no_listing", async () => {
  const w = realWorld();
  w.byTx.clear();
  w.byPayee.clear();
  const out = await check(w, { transaction: REAL[1]!.tx });
  assert.equal(out.payee.status, "no_listing");
  assert.equal(out.delivery.status, "not_checked");
  const withUrl = await check(w, { transaction: REAL[1]!.tx, url: "https://unlisted.example.com/x" });
  assert.equal(withUrl.payee.status, "no_listing");
});

test("要約は英語の事実だけで、we/our・em ダッシュ・セミコロン区切りの誤用を含まない", async () => {
  const w = realWorld();
  const out = await check(w, { transaction: REAL[0]!.tx, url: REAL[0]!.url });
  const s = out.refund_basis.summary;
  assert.equal(/\b(we|our|us)\b/i.test(s), false);
  assert.equal(/[—–]/.test(s), false);
  assert.match(s, /Checked by vet402 at 2026-12-08T06:00:00.000Z/);
  assert.match(s, /it did not see the response this payer received/);
});

// ---- HTTP ----

let ipSeq = 0;
function freshIp(): string {
  ipSeq += 1;
  return `198.51.100.${ipSeq}`;
}

async function post(body: unknown, ip: string, deps: AfterPayDeps | null) {
  const { handleAfterPay } = await import("@/lib/after-pay/handle");
  const req = new NextRequest("http://localhost/api/v1/after-pay", {
    method: "POST",
    headers: { "content-type": "application/json", "x-real-ip": ip },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return handleAfterPay(req, () => deps);
}

test("HTTP: 200 で同じ結果を返し、入力の URL の秘密のクエリと生の IP を応答にもログにも残さない", async () => {
  const w = realWorld();
  const ip = freshIp();
  const logged: string[] = [];
  const orig = { error: console.error, warn: console.warn, log: console.log, info: console.info };
  for (const k of ["error", "warn", "log", "info"] as const) {
    console[k] = (...a: unknown[]) => {
      logged.push(a.map(String).join(" "));
    };
  }
  try {
    const c = REAL[0]!;
    const res = await post({ network: "eip155:8453", transaction: c.tx, url: `${c.url}?apikey=SECRETKEY123` }, ip, {
      ...(await depsOf(w)),
      listingByUrl: async (url) => (url.startsWith(c.url) ? w.listings.get(c.url)! : null),
    });
    assert.equal(res.status, 200);
    const text = await res.text();
    const body = JSON.parse(text);
    assert.equal(body.payee.status, "match");
    assert.equal(body.delivery.status, "delivered");
    assert.equal(text.includes("SECRETKEY123"), false);
    assert.equal(text.includes(ip), false);
    for (const [k, v] of res.headers) assert.equal(`${k}:${v}`.includes(ip), false, k);

    const broken = await post({ network: "eip155:8453", transaction: c.tx }, ip, {
      ...(await depsOf(w)),
      listingByTx: async () => {
        throw new Error(`db failed for ${ip} with key SECRETKEY123`);
      },
    });
    assert.equal(broken.status, 503);
    const brokenText = await broken.text();
    assert.equal(brokenText.includes(ip), false);
    assert.equal(brokenText.includes("SECRETKEY123"), false);
  } finally {
    Object.assign(console, orig);
  }
  for (const line of logged) {
    assert.equal(line.includes(ip), false, `log has raw IP: ${line}`);
  }
});

test("HTTP: 入力の誤りは 400（壊れた JSON・tx 無し・http の URL・壊れた payer・壊れた method）", async () => {
  const w = realWorld();
  const deps = await depsOf(w);
  const cases: [unknown, string][] = [
    ["{not json", "invalid_body"],
    [{ network: "eip155:8453" }, "invalid_body"],
    [{ network: "eip155:8453", transaction: REAL[0]!.tx, url: "http://example.com/x" }, "invalid_url"],
    [{ network: "eip155:8453", transaction: REAL[0]!.tx, payer: "not a wallet!" }, "invalid_payer"],
    [{ network: "eip155:8453", transaction: REAL[0]!.tx, method: "get it" }, "invalid_method"],
    [{ network: "eip155:8453", transaction: "0x12" }, "invalid_transaction"],
    [{ paymentResponse: "%%%" }, "invalid_payment_response"],
  ];
  for (const [body, code] of cases) {
    const res = await post(body, freshIp(), deps);
    assert.equal(res.status, 400, code);
    assert.equal((await res.json()).error, code);
  }
});

test("HTTP: DB が無ければ 503（掲載が無いとは言わない）", async () => {
  const res = await post({ network: "eip155:8453", transaction: REAL[0]!.tx }, freshIp(), null);
  assert.equal(res.status, 503);
  assert.equal((await res.json()).error, "temporarily_unavailable");
  assert.equal(res.headers.get("retry-after"), "30");
});

test("HTTP: IP ごとの回数（keyless-limits の AFTER_PAY_KEYLESS_LIMIT）を超えると 429", async () => {
  const ip = freshIp();
  const deps = await depsOf(emptyWorld());
  let last = await post({ network: "eip155:8453", transaction: `0x${"11".repeat(32)}` }, ip, deps);
  for (let i = 1; i < AFTER_PAY_KEYLESS_LIMIT; i++) {
    last = await post({ network: "eip155:8453", transaction: `0x${"11".repeat(32)}` }, ip, deps);
  }
  assert.equal(last.status, 200);
  const blocked = await post({ network: "eip155:8453", transaction: `0x${"11".repeat(32)}` }, ip, deps);
  assert.equal(blocked.status, 429);
});

// ---- MCP ----

test("MCP check_after_payment は HTTP と同じ照合を返す", async () => {
  const { runCheckAfterPayment } = await import("@/lib/mcp/tools");
  const w = realWorld();
  const c = REAL[2]!;
  const out = await runCheckAfterPayment({ network: "eip155:8453", transaction: c.tx, url: c.url }, await depsOf(w));
  assert.equal(out.payee.status, "match");
  assert.equal(out.delivery.status, "delivered");
  assert.equal(out.payment.to, c.payTo);
  await assert.rejects(runCheckAfterPayment({ network: "eip155:8453" }, await depsOf(w)), /invalid_body/);
});

test("llms-full-prose・/docs/api・openapi・/docs/mcp に after-pay の節がある", async () => {
  const { readFileSync } = await import("node:fs");
  const { apiDocsPageText } = await import("./lib/api-docs-source");
  const llms = readFileSync("public/llms-full-prose.txt", "utf8");
  const line = llms.split("\n").find((l) => l.includes("/api/v1/after-pay"));
  assert.ok(line, "llms-full-prose に after-pay が無い");
  assert.equal(/[—–]/.test(line), false);
  assert.equal(/\b(we|our|us)\b/i.test(line), false);
  assert.ok(line.includes(`${AFTER_PAY_KEYLESS_LIMIT} requests a minute per IP`));
  assert.ok(apiDocsPageText().includes('path: "/api/v1/after-pay"'));
  assert.ok(readFileSync("docs/openapi.yaml", "utf8").includes("/api/v1/after-pay:"));
  assert.ok(readFileSync("src/app/docs/mcp/page.tsx", "utf8").includes('["check_after_payment", TOOL_TEXT.check_after_payment]'));
});
