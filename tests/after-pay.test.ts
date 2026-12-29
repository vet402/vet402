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
import type { AfterPayCandidate, AfterPayDeliveryRecord, AfterPayDeps, DeclaredAccept } from "@/lib/after-pay/check";
import type { PaymentProof } from "@/lib/payment-proof/handle";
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

const BASE = "eip155:8453";
const USDC = BASE_USDC.toLowerCase();

function accept(network: string, payTo: string, asset: string | null = null): DeclaredAccept {
  return { network, pay_to: network.startsWith("eip155:") ? payTo.toLowerCase() : payTo, asset };
}

/** 1 行の掲載。accepts を省くと payee_id の 1 件（Base の USDC）を accepts に入れる。 */
function cand(r: EndpointRef, accepts?: DeclaredAccept[]): AfterPayCandidate {
  if (accepts) return { ref: r, accepts };
  const at = r.payee_id ? r.payee_id.lastIndexOf(":") : -1;
  return { ref: r, accepts: r.payee_id ? [accept(r.payee_id.slice(0, at), r.payee_id.slice(at + 1), USDC)] : [] };
}

function field(delivered: number, missed: number, observatoryId: string, lastAt: string | null, network: string | null = BASE): BazaarDeliveryField {
  return {
    paidAttempts30d: delivered + missed,
    delivered30d: delivered,
    settledNotDelivered30d: missed,
    deliveryRateLowerBps30d: delivered + missed > 0 ? 2065 : null,
    deliveryRateBand30d: "insufficient",
    lastAttemptAt30d: lastAt,
    lastDeliveredAt30d: delivered > 0 ? lastAt : null,
    recordUrl: `https://vet402.com/observatory/e/${observatoryId}`,
    network,
  };
}

type World = {
  receipts: Map<string, Receipt>;
  listings: Map<string, AfterPayCandidate[]>;
  byTx: Map<string, AfterPayCandidate[]>;
  byPayee: Map<string, AfterPayCandidate[]>;
  /** key = `${url}|${network}`（払ったチェーンで絞った delivery 欄）。 */
  delivery: Map<string, BazaarDeliveryField | AfterPayDeliveryRecord>;
  proofs?: Map<string, PaymentProof>;
};

function emptyWorld(): World {
  return { receipts: new Map(), listings: new Map(), byTx: new Map(), byPayee: new Map(), delivery: new Map() };
}

function realWorld(): World {
  const w = emptyWorld();
  for (const c of REAL) {
    w.receipts.set(c.tx, transferReceipt(VET402_PAYER, c.payTo, c.amount, c.block));
    const r = cand(ref(c.url, `eip155:8453:${c.payTo}`, c.observatoryId));
    w.listings.set(c.url, [r]);
    w.byTx.set(c.tx, [r]);
    w.byPayee.set(`eip155:8453:${c.payTo}`, [r]);
    w.delivery.set(`${c.url}|${BASE}`, field(1, 0, c.observatoryId, c.lastAt));
  }
  return w;
}

async function depsOf(w: World, calls?: string[]): Promise<AfterPayDeps> {
  const { readPaymentProof } = await import("@/lib/payment-proof/handle");
  return {
    now: () => new Date("2026-12-08T06:00:00.000Z"),
    proof: async (input) =>
      w.proofs?.get(input.transaction) ??
      readPaymentProof(input, { now: () => new Date("2026-12-08T06:00:00.000Z"), readers: { evm: () => evmClient(w.receipts) as never } }),
    listingsByUrl: async (url) => {
      calls?.push("url");
      return w.listings.get(url) ?? [];
    },
    listingsByTx: async (tx) => {
      calls?.push("tx");
      return w.byTx.get(tx) ?? [];
    },
    listingsByPayee: async (id) => {
      calls?.push("payee");
      return w.byPayee.get(id) ?? [];
    },
    delivery: async (q) => {
      calls?.push("delivery");
      const f = w.delivery.get(`${q.url}|${q.network}`);
      if (!f) return null;
      return "field" in f ? f : { field: f, purchase_networks: [f.network ?? q.network] };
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
      assert.equal(out.delivery.network, BASE);
      assert.match(out.refund_basis.summary!, new RegExp(`is the one payTo the vet402 catalog lists for GET ${c.url.replace(/[.?/]/g, "\\$&")}`));
      assert.equal(/Request:/.test(out.refund_basis.summary!), false, "no refund request without a ground");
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
  w.listings.set(url, [cand(ref(url, `eip155:8453:${declared}`))]);
  w.delivery.set(`${url}|${BASE}`, field(3, 0, "11111111-1111-4111-8111-111111111111", "2026-12-07T00:00:00.000Z"));
  const out = await check(w, { transaction: tx, url });
  assert.equal(out.payment.status, "confirmed");
  assert.equal(out.payee.status, "mismatch");
  assert.equal(out.payee.paid_to, elsewhere);
  assert.equal(out.payee.listing?.declared_pay_to, `eip155:8453:${declared}`);
  assert.deepEqual(out.payee.declared_pay_tos, [`eip155:8453:${declared}`]);
  assert.deepEqual(out.refund_basis.grounds, ["paid_to_not_declared_pay_to"]);
  assert.match(out.refund_basis.summary!, /lists 1 payTo entry for GET .* across 1 listing row \(eip155:8453:0x2222.*\)\. It is not eip155:8453:0x3333/);
  assert.match(out.refund_basis.summary!, /^Request: this payment went to an address the listing does not name/m);
});

test("行の代表（payee_id）が別チェーンでも、その行の accepts に払ったチェーン・受取先・資産があれば match", async () => {
  const w = emptyWorld();
  const url = "https://api.example.com/chain";
  const tx = `0x${"ce".repeat(32)}`;
  const payee = "0x2222222222222222222222222222222222222222";
  w.receipts.set(tx, transferReceipt("0x1111111111111111111111111111111111111111", payee, 1n, 10n));
  // pay_to / payee_id は accepts[0] の代表。accepts[1] が Base の受取先。
  w.listings.set(url, [cand(ref(url, `eip155:137:${payee}`), [accept("eip155:137", payee, "0xpolygonusdc"), accept(BASE, payee, USDC)])]);
  const out = await check(w, { transaction: tx, url });
  assert.equal(out.payee.status, "match");
  assert.equal(out.payee.listing?.declared_pay_to, `${BASE}:${payee}`);
  assert.deepEqual(out.refund_basis.grounds, []);
});

test("同じ URL・method の別の行（チェーンごとの行）に当たれば match", async () => {
  const w = emptyWorld();
  const url = "https://api.example.com/rows";
  const tx = `0x${"cf".repeat(32)}`;
  const onBase = "0x2222222222222222222222222222222222222222";
  w.receipts.set(tx, transferReceipt("0x1111111111111111111111111111111111111111", onBase, 1n, 10n));
  w.listings.set(url, [
    cand(ref(url, "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp:12Ec2cJmfR1C9uwejzxcuMhUgEC7wDrLgm1wBvvR5w9E"), [
      accept("solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", "12Ec2cJmfR1C9uwejzxcuMhUgEC7wDrLgm1wBvvR5w9E", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"),
    ]),
    cand(ref(url, `${BASE}:${onBase}`, "44444444-4444-4444-8444-444444444444")),
  ]);
  const out = await check(w, { transaction: tx, url });
  assert.equal(out.payee.status, "match");
  assert.equal(out.payee.listings_checked, 2);
  assert.equal(out.payee.declared_pay_tos_total, 2);
});

test("どの行・どの accepts にも払ったチェーンの受取先が無ければ mismatch（同じアドレスでも別チェーンは当たらない）", async () => {
  const w = emptyWorld();
  const url = "https://api.example.com/other-chain";
  const tx = `0x${"d0".repeat(32)}`;
  const payee = "0x2222222222222222222222222222222222222222";
  w.receipts.set(tx, transferReceipt("0x1111111111111111111111111111111111111111", payee, 1n, 10n));
  w.listings.set(url, [cand(ref(url, `eip155:137:${payee}`), [accept("eip155:137", payee, "0xpolygonusdc")])]);
  const out = await check(w, { transaction: tx, url });
  assert.equal(out.payee.status, "mismatch");
});

test("受取先は合い資産だけが宣言と違えば payee_match_asset_unverified で、返金の根拠にも要約の Request にも入れない", async () => {
  const w = emptyWorld();
  const url = "https://api.example.com/asset";
  const tx = `0x${"d1".repeat(32)}`;
  const payee = "0x2222222222222222222222222222222222222222";
  w.receipts.set(tx, transferReceipt("0x1111111111111111111111111111111111111111", payee, 1n, 10n));
  w.listings.set(url, [cand(ref(url, `${BASE}:${payee}`, "55555555-5555-4555-8555-555555555555"), [accept(BASE, payee, "0x00000000000000000000000000000000000000aa")])]);
  w.delivery.set(`${url}|${BASE}`, field(2, 0, "55555555-5555-4555-8555-555555555555", "2026-12-06T00:00:00.000Z"));
  const out = await check(w, { transaction: tx, url });
  assert.equal(out.payee.status, "payee_match_asset_unverified");
  assert.equal(out.payee.listing?.declared_pay_to, `${BASE}:${payee}`);
  assert.deepEqual(out.refund_basis.grounds, []);
  assert.equal(/Request:/.test(out.refund_basis.summary!), false);
  assert.match(out.refund_basis.summary!, /did not confirm the asset\. This is not counted as a wrong recipient\./);
  assert.equal(out.delivery.status, "delivered", "届いたかは受取先の合った行で読む");
});

test("資産の表記だけが違う（大文字小文字の違う Solana の mint）も mismatch にしない", async () => {
  const w = exaWorld();
  const solRow = w.listings.get(EXA)![1]!;
  const lowered = { ...solRow, accepts: [accept(SOL, "12Ec2cJmfR1C9uwejzxcuMhUgEC7wDrLgm1wBvvR5w9E", "epjfwdd5aufqssqem2qn1xzybapc8g4wegGkzwytdt1v")] };
  w.listings.set(EXA, [w.listings.get(EXA)![0]!, lowered]);
  const out = await check(w, { network: SOL, transaction: EXA_TX, url: EXA });
  assert.equal(out.payee.status, "payee_match_asset_unverified");
  assert.deepEqual(out.refund_basis.grounds, []);
});

test("受取先がどれにも合わないときは、資産に関係なく mismatch で根拠が立つ（今までどおり）", async () => {
  const w = emptyWorld();
  const url = "https://api.example.com/asset-and-payee";
  const tx = `0x${"d2".repeat(32)}`;
  w.receipts.set(tx, transferReceipt("0x1111111111111111111111111111111111111111", "0x3333333333333333333333333333333333333333", 1n, 10n));
  w.listings.set(url, [cand(ref(url, `${BASE}:0x2222222222222222222222222222222222222222`), [accept(BASE, "0x2222222222222222222222222222222222222222", "0x00000000000000000000000000000000000000aa")])]);
  const out = await check(w, { transaction: tx, url });
  assert.equal(out.payee.status, "mismatch");
  assert.deepEqual(out.refund_basis.grounds, ["paid_to_not_declared_pay_to"]);
});

// 本番の公開 API（2026-12-08 06:10 UTC）から写した vet402 自身の Solana の購入:
//   GET /api/v1/receipts?url=https://api.exa.ai/search の 1 件（tx 41CXf9Yc…・pay_to 12Ec2cJm…・asset EPjF…）
//   POST /api/v1/payment-proof（block 478376406・amount 7000）
//   GET /api/v1/resolve?q=https://api.exa.ai/search（POST の行が Base と Solana の 2 つ。resource の代表は Base）
//   GET /api/v1/delivery/sellers.json の Solana の行（8617f5f0…・paid 10・delivered 10）
const EXA = "https://api.exa.ai/search";
const SOL = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const EXA_TX = "41CXf9YcSUtNvnx3XMAEZy4HkeXXuA6dSLGCZrvcPk1PxEK3BJBRY7xXPhY4Pm21wy8w4AvkaVLRrnqaM47CdM2p";
function exaWorld(): World {
  const w = emptyWorld();
  w.proofs = new Map([
    [
      EXA_TX,
      {
        found: true,
        network: SOL,
        tx: EXA_TX,
        block: "478376406",
        from: "34CMQ3HB3aDWPxwAbLSbQPrBtrFhi354zAsfbb3z5v2z",
        to: "12Ec2cJmfR1C9uwejzxcuMhUgEC7wDrLgm1wBvvR5w9E",
        asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
        amount: "7000",
        status: "confirmed",
        explorer: `https://solscan.io/tx/${EXA_TX}`,
        as_of: "2026-12-08T06:10:49.035Z",
      },
    ],
  ]);
  const baseRow = cand(ref(EXA, "eip155:8453:0x6d6e695b09861467c7d462f5aaf31cf3540b9192", "521e929e-5f89-4603-a964-d1812caf118f", "POST"));
  const solRow = cand(ref(EXA, `${SOL}:12Ec2cJmfR1C9uwejzxcuMhUgEC7wDrLgm1wBvvR5w9E`, "8617f5f0-184b-4111-9c5d-4dd235bd9353", "POST"), [
    accept(SOL, "12Ec2cJmfR1C9uwejzxcuMhUgEC7wDrLgm1wBvvR5w9E", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"),
  ]);
  w.listings.set(EXA, [baseRow, solRow]);
  w.byTx.set(EXA_TX, [baseRow, solRow]);
  w.delivery.set(`${EXA}|${BASE}`, field(3, 0, "521e929e-5f89-4603-a964-d1812caf118f", "2026-11-28T18:01:54.553Z"));
  w.delivery.set(`${EXA}|${SOL}`, field(10, 0, "8617f5f0-184b-4111-9c5d-4dd235bd9353", "2026-12-07T00:01:16.992Z", SOL));
  return w;
}

test("本番の Solana の支払い（api.exa.ai/search・tx 41CXf9Yc…）: url つきでも url なしでも match、届いたかは Solana の行で読む", async () => {
  for (const withUrl of [true, false]) {
    const out = await check(exaWorld(), { network: SOL, transaction: EXA_TX, url: withUrl ? EXA : undefined });
    assert.equal(out.payment.status, "confirmed");
    assert.equal(out.payee.status, "match", withUrl ? "url" : "tx-only");
    assert.equal(out.payee.listing?.declared_pay_to, `${SOL}:12Ec2cJmfR1C9uwejzxcuMhUgEC7wDrLgm1wBvvR5w9E`);
    assert.equal(out.payee.listings_checked, 2);
    assert.equal(out.delivery.status, "delivered");
    assert.equal(out.delivery.network, SOL);
    assert.equal(out.delivery.delivered_30d, 10);
    assert.equal(out.delivery.record_url, "https://vet402.com/observatory/e/8617f5f0-184b-4111-9c5d-4dd235bd9353");
    assert.deepEqual(out.refund_basis.grounds, []);
    assert.equal(/Request:/.test(out.refund_basis.summary!), false);
  }
});

test("届けていない売り手（vet402 の記録で settled_not_delivered だけ）は not_delivered と根拠", async () => {
  // 件数の形は本番の sellers.json の行（agent402.tools/api/skill/crypto-dossier POST: paid 1・delivered 0・settled_not_delivered 1）を写した。
  const w = emptyWorld();
  const url = "https://agent402.tools/api/skill/crypto-dossier";
  const tx = `0x${"de".repeat(32)}`;
  const payee = "0x4444444444444444444444444444444444444444";
  w.receipts.set(tx, transferReceipt("0x1111111111111111111111111111111111111111", payee, 1_000n, 11n));
  w.listings.set(url, [cand(ref(url, `eip155:8453:${payee}`, "22222222-2222-4222-8222-222222222222", "POST"))]);
  w.delivery.set(`${url}|${BASE}`, field(0, 1, "22222222-2222-4222-8222-222222222222", "2026-12-06T00:00:00.000Z"));
  const out = await check(w, { transaction: tx, url });
  assert.equal(out.payee.status, "match");
  assert.equal(out.delivery.status, "not_delivered");
  assert.deepEqual(out.refund_basis.grounds, ["seller_not_delivering_in_vet402_record"]);
  assert.match(out.refund_basis.summary!, /Delivered with a non-empty 2xx: 0\. Paid without that: 1\./);
  assert.match(out.refund_basis.summary!, /^Request: vet402's own paid requests to this listing were settled without a usable response/m);
});

test("届けた回と届けなかった回が混ざる売り手は mixed", async () => {
  const w = emptyWorld();
  const url = "https://api.example.com/mixed";
  const tx = `0x${"df".repeat(32)}`;
  const payee = "0x5555555555555555555555555555555555555555";
  w.receipts.set(tx, transferReceipt("0x1111111111111111111111111111111111111111", payee, 1n, 12n));
  w.listings.set(url, [cand(ref(url, `eip155:8453:${payee}`))]);
  w.delivery.set(`${url}|${BASE}`, field(4, 2, "33333333-3333-4333-8333-333333333333", "2026-12-06T00:00:00.000Z"));
  const out = await check(w, { transaction: tx, url });
  assert.equal(out.delivery.status, "mixed");
  assert.deepEqual(out.refund_basis.grounds, ["seller_mixed_delivery_in_vet402_record"]);
});

test("掲載中の delivery 欄に記録が無い URL は no_record_in_active_listings（買っていないとも届いていないとも言い切らない）", async () => {
  const w = emptyWorld();
  const url = "https://api.example.com/never-bought";
  const tx = `0x${"e0".repeat(32)}`;
  const payee = "0x6666666666666666666666666666666666666666";
  w.receipts.set(tx, transferReceipt("0x1111111111111111111111111111111111111111", payee, 1n, 13n));
  w.listings.set(url, [cand(ref(url, `eip155:8453:${payee}`))]);
  const out = await check(w, { transaction: tx, url });
  assert.equal(out.payee.status, "match");
  assert.equal(out.delivery.status, "no_record_in_active_listings");
  assert.match(out.delivery.note ?? "", /covers listings that are active in the catalog/);
  assert.equal(/vet402 has no paid request/.test(out.refund_basis.summary!), false);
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
  assert.match(out.refund_basis.summary!, /was not found on eip155:8453 yet\. It may not be indexed yet\. Check again later\./);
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
  const s = out.refund_basis.summary!;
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
      listingsByUrl: async (url) => (url.startsWith(c.url) ? w.listings.get(c.url)! : []),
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
      listingsByTx: async () => {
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

test("HTTP: 取引の形が違う時は、その網の形と例を言う。例は検査を通る", async () => {
  const { SETTLEMENT_TX_FORMS, isWellFormedSettlementTx } = await import("@/lib/validation/settlement-tx");
  const deps = await depsOf(realWorld());
  for (const [body, name, chain] of [
    [{ network: "eip155:8453", transaction: "0x12" }, "Base", "evm"],
    [{ network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", transaction: "0x12" }, "Solana", "solana"],
    [{ paymentResponse: Buffer.from(JSON.stringify({ network: "eip155:8453", transaction: "0x12" })).toString("base64") }, "Base", "evm"],
    [{ network: "eip155:8453", transaction: "a".repeat(200) }, "Base", "evm"],
  ] as const) {
    const out = await (await post(body, freshIp(), deps)).json();
    assert.equal(out.error, "invalid_transaction");
    const { form, example } = SETTLEMENT_TX_FORMS[chain];
    assert.equal(out.message, `transaction must be a transaction id on that chain. On ${name} it is ${form}, for example ${example}.`);
    assert.equal(isWellFormedSettlementTx(example, chain), true);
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
  // 2026-12-23: /docs/mcp は手書きの一覧をやめ、登録そのもの（mcpToolList）を並べる。
  const { mcpToolList } = await import("@/lib/mcp/tool-list");
  assert.ok(mcpToolList().some((t) => t.name === "check_after_payment"));
  assert.match(readFileSync("src/app/docs/mcp/page.tsx", "utf8"), /const tools = mcpToolList\(\);[\s\S]*\{tools\.map\(\(tool\) => \(/);
  const after = readFileSync("src/app/docs/after-payment/page.tsx", "utf8");
  assert.match(after, /HTTP uses <code>paymentResponse<\/code> and MCP uses <code>payment_response<\/code>/);
  assert.match(readFileSync("src/app/sitemap.ts", "utf8"), /\/docs\/after-payment/);
});

test("本番の読み手: raw_accepts の全部の要素を宣言に直す（v1 の網名は CAIP-2 に寄せ、EVM は小文字）", async () => {
  const { candidateOfRow } = await import("@/lib/after-pay/deps");
  const c = candidateOfRow({
    observatory_id: "521e929e-5f89-4603-a964-d1812caf118f",
    endpoint_hash: null,
    resource_id: "r".repeat(64),
    canonical_url: EXA,
    method: "POST",
    payee_id: "eip155:8453:0x6d6e695b09861467c7d462f5aaf31cf3540b9192",
    status: "active",
    first_seen: null,
    last_seen: null,
    raw_accepts: [
      { network: "base", payTo: "0x6D6E695B09861467C7D462F5AAF31CF3540B9192", asset: BASE_USDC },
      { network: "solana", payTo: "12Ec2cJmfR1C9uwejzxcuMhUgEC7wDrLgm1wBvvR5w9E", asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" },
      { network: "base" },
      "broken",
    ],
  });
  assert.equal(c.ref.catalog_status, "listed");
  assert.deepEqual(c.accepts, [
    { network: BASE, pay_to: "0x6d6e695b09861467c7d462f5aaf31cf3540b9192", asset: BASE_USDC },
    { network: SOL, pay_to: "12Ec2cJmfR1C9uwejzxcuMhUgEC7wDrLgm1wBvvR5w9E", asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" },
  ]);
});

test("本番の読み手: delivery 欄は払ったチェーンの行だけを選び、照合に当たった行を優先する", async () => {
  const { pickDeliveryRow } = await import("@/lib/after-pay/deps");
  const row = (endpoint_id: string, network: string | null) =>
    ({ endpoint_id, url: EXA, method: "POST", network, window_purchase_networks: network ? [network] : [], delivered_30d: 1, settled_not_delivered_30d: 0, paid_attempts_30d: 1 }) as never;
  const rows = [row("base-row", BASE), row("sol-row-a", SOL), row("sol-row-b", SOL)];
  assert.equal((pickDeliveryRow(rows, { url: EXA, method: "POST", network: SOL, endpointId: "sol-row-b" }) as { endpoint_id: string }).endpoint_id, "sol-row-b");
  assert.equal((pickDeliveryRow(rows, { url: EXA, method: "POST", network: SOL, endpointId: "base-row" }) as { endpoint_id: string }).endpoint_id, "sol-row-a");
  assert.equal(pickDeliveryRow(rows, { url: EXA, method: "POST", network: "eip155:137", endpointId: null }), null);
  assert.equal(pickDeliveryRow(rows, { url: EXA, method: "GET", network: BASE, endpointId: null }), null);
});

// 本番の公開 API（2026-12-08 06:37 UTC）から写した vet402 自身の Stellar の購入:
//   GET /api/v1/receipts?url=https://agent402.tools/api/skill/search-and-cite（POST・stellar:pubnet・tx e4d63cad…・2026-12-01）
//   POST /api/v1/payment-proof（block 65759439・amount 930000・asset USDC:GA5Z…）
//   GET /api/v1/delivery/sellers.json の行は eip155:8453 の 1 行だけ（b3ee6622…・paid 1・delivered 1）。
//   同じ API に network=stellar:pubnet を付けてもこの行が返る（window_purchase_networks に Stellar が入っている）。
const CITE = "https://agent402.tools/api/skill/search-and-cite";
const XLM = "stellar:pubnet";
const CITE_TX = "e4d63cadc3149c7b5d85094e97b2fb5dbe25a86b0bfeff7b09de9a0f0d5be063";
const CITE_PAYEE = "GDNJXCKW7ZM7GEEVP674TWPU26YJNBQ2FI4ZIPRKTPTNUEJMDHFJWWRL";
const CITE_ROW = {
  endpoint_id: "b3ee6622-6208-4146-8230-db4e71e907a2",
  url: CITE,
  method: "POST",
  network: XLM,
  listing_network: BASE,
  window_purchase_networks: [XLM],
  paid_attempts_30d: 1,
  delivered_30d: 1,
  settled_not_delivered_30d: 0,
  last_attempt_at_30d: "2026-12-01T00:01:25.549Z",
  last_delivered_at_30d: "2026-12-01T00:01:25.549Z",
  record_url: "https://vet402.com/observatory/e/b3ee6622-6208-4146-8230-db4e71e907a2",
};

test("pickDeliveryRow returns the Base row when Celo and Base rows share an endpoint", async () => {
  const { pickDeliveryRow } = await import("@/lib/after-pay/deps");
  const rows = [
    { ...CITE_ROW, network: "eip155:42220", paid_attempts_30d: 5, listing_network: BASE },
    { ...CITE_ROW, network: BASE, paid_attempts_30d: 1, listing_network: BASE },
  ];
  const hit = pickDeliveryRow(rows as never, { url: CITE, method: "POST", network: BASE, endpointId: CITE_ROW.endpoint_id });
  assert.equal(hit?.network, BASE);
  assert.equal(hit?.paid_attempts_30d, 1);
});

test("本番の読み手: 本線（accepts[0]）以外のチェーンの購入も、sellers.json と同じく 行の network が払ったチェーンと一致する行を返す", async () => {
  const { pickDeliveryRow } = await import("@/lib/after-pay/deps");
  const got = pickDeliveryRow([CITE_ROW as never], { url: CITE, method: "POST", network: XLM, endpointId: null }) as { endpoint_id: string } | null;
  assert.equal(got?.endpoint_id, CITE_ROW.endpoint_id);
  assert.equal(pickDeliveryRow([CITE_ROW as never], { url: CITE, method: "POST", network: "eip155:137", endpointId: null }), null);
});

test("本番の Stellar の支払い（search-and-cite・tx e4d63cad…）: 記録が無いとは言わず、チェーンをまたぐ件数に on <チェーン> を付けない", async () => {
  const w = emptyWorld();
  w.proofs = new Map([
    [
      CITE_TX,
      {
        found: true,
        network: XLM,
        tx: CITE_TX,
        block: "65759439",
        from: "GCEOU7BSH7RIVZXYQJUYBS76YCTNVB63XWZGT5ZNPWMJW6MUQKN2KX7C",
        to: CITE_PAYEE,
        asset: "USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
        amount: "930000",
        status: "confirmed",
        explorer: `https://stellar.expert/explorer/public/tx/${CITE_TX}`,
        as_of: "2026-12-08T06:37:27.243Z",
      },
    ],
  ]);
  // 行は 1 つ（代表は Base）。Stellar の受取先は accepts の 2 番目。受領証の asset は Soroban の契約 id（CCW67…）で、チェーンの読みの表記（USDC:GA5Z…）と違う。
  const row = cand(ref(CITE, `${BASE}:0xabf4fabd7c416fb67202e5f9002389fc75e2a9d0`, CITE_ROW.endpoint_id, "POST"), [
    accept(BASE, "0xabf4fabd7c416fb67202e5f9002389fc75e2a9d0", USDC),
    accept(XLM, CITE_PAYEE, "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75"),
  ]);
  w.listings.set(CITE, [row]);
  const { pickDeliveryRow } = await import("@/lib/after-pay/deps");
  const { bazaarDeliveryFieldFromFeedRow } = await import("@/lib/delivery/bazaar-field");
  const deps = await depsOf(w);
  deps.delivery = async (q) => {
    const r = pickDeliveryRow([CITE_ROW as never], q);
    return r ? { field: bazaarDeliveryFieldFromFeedRow(r), purchase_networks: CITE_ROW.window_purchase_networks } : null;
  };
  const { buildAfterPay } = await import("@/lib/after-pay/check");
  const out = await buildAfterPay({ network: XLM, transaction: CITE_TX, payer: null, url: CITE, method: "POST" }, deps);
  assert.equal(out.payee.status, "payee_match_asset_unverified", "受取先は合い、資産は表記が違う");
  assert.notEqual(out.delivery.status, "no_record_in_active_listings");
  assert.equal(out.delivery.status, "delivered");
  assert.equal(out.delivery.delivered_30d, 1);
  assert.deepEqual(out.refund_basis.grounds, []);
  assert.equal(/no paid request/.test(out.refund_basis.summary!), false);
});

test("Base で払った人に、他のチェーンを含む件数を on eip155:8453 と書かない", async () => {
  const w = realWorld();
  const c = REAL[0]!;
  w.delivery.set(`${c.url}|${BASE}`, { field: field(5, 1, c.observatoryId, c.lastAt, null), purchase_networks: [BASE, XLM] });
  const out = await check(w, { transaction: c.tx, url: c.url });
  assert.equal(out.delivery.counts_scope, "all_chains");
  assert.deepEqual(out.delivery.purchase_networks, [BASE, XLM]);
  assert.equal(/Delivery record on eip155:8453/.test(out.refund_basis.summary!), false);
  assert.match(out.refund_basis.summary!, /paid requests to this listing itself, counted on any chain \(chains in this window: eip155:8453, stellar:pubnet\)/);
  // 届いた記録だけの時は、売り手に送る文に配達の行を書かない。
  const deliveredOnly = await check(realWorld(), { transaction: c.tx, url: c.url });
  assert.equal(deliveredOnly.delivery.counts_scope, "paid_chain");
  assert.doesNotMatch(deliveredOnly.refund_basis.summary!, /Delivery record/);
  const missed = realWorld();
  missed.delivery.set(`${c.url}|${BASE}`, { field: field(5, 1, c.observatoryId, c.lastAt), purchase_networks: [BASE] });
  const only = await check(missed, { transaction: c.tx, url: c.url });
  assert.equal(only.delivery.counts_scope, "paid_chain");
  assert.match(only.refund_basis.summary!, /^Delivery record on eip155:8453: /m);
});

test("本物のフィード行（window に複数鎖）でも払った鎖の行の件数だけを paid_chain で返す", async () => {
  const w = realWorld();
  const c = REAL[0]!;
  const { pickDeliveryRow } = await import("@/lib/after-pay/deps");
  const { bazaarDeliveryFieldFromFeedRow } = await import("@/lib/delivery/bazaar-field");
  const baseRow = {
    endpoint_id: c.observatoryId,
    url: c.url,
    method: "GET",
    network: BASE,
    listing_network: BASE,
    window_purchase_networks: [BASE, XLM],
    paid_attempts_30d: 3,
    delivered_30d: 2,
    settled_not_delivered_30d: 1,
    last_delivered_at_30d: c.lastAt,
    last_attempt_at_30d: c.lastAt,
    record_url: `https://vet402.com/observatory/e/${c.observatoryId}`,
    delivery_rate_band_30d: null,
    host: "example",
    policy_allows: [],
    listed_in: "bazaar",
    price_usd: 0.01,
    bazaar_payers_30d: 1,
    last_delivered_pay_to_30d: null,
    last_delivered_tx_30d: null,
    last_delivered_network_30d: BASE,
  } as never;
  const stellarRow = { ...(baseRow as object), endpoint_id: "stellar-ep", network: XLM, paid_attempts_30d: 9 } as never;
  const deps = await depsOf(w);
  deps.delivery = async (q) => {
    const r = pickDeliveryRow([baseRow, stellarRow], q);
    return r ? { field: bazaarDeliveryFieldFromFeedRow(r), purchase_networks: r.window_purchase_networks } : null;
  };
  const { buildAfterPay } = await import("@/lib/after-pay/check");
  const out = await buildAfterPay(
    { network: BASE, transaction: c.tx, payer: null, url: c.url, method: null },
    deps,
  );
  assert.equal(out.delivery.counts_scope, "paid_chain");
  assert.deepEqual(out.delivery.purchase_networks, [BASE]);
  assert.equal(out.delivery.paid_attempts_30d, 3);
  assert.match(out.refund_basis.summary!, /^Delivery record on eip155:8453: /m);
});

test("HTTP: 網の名前が constructor や __proto__ でも、長すぎる取引は 400", async () => {
  const deps = await depsOf(realWorld());
  for (const network of ["constructor", "__proto__"]) {
    const res = await post({ network, transaction: "a".repeat(200) }, freshIp(), deps);
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, "invalid_transaction");
  }
});
