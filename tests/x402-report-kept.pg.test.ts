// POST /api/v1/payments/x402: 報告を Base の取引と照らし、通った物だけを鍵の id の横に残す。通らない物は 422 で、行を作らない。
// /docs/safe-pay の SAFE_PAY_KEEPS の文の、サーバーの側。鎖は手元の答えで表し、外へは出ない。
// Run: createdb -T vouch_test vouch_reportkept && TEST_DATABASE_URL=postgres://localhost/vouch_reportkept npx tsx --test --test-force-exit tests/x402-report-kept.pg.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("x402 report (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.API_KEY_PEPPER = process.env.API_KEY_PEPPER ?? "x402-report-kept-test-pepper";
  process.env.BASE_RPC_URL = "https://rpc.example";
  delete process.env.SKIP_CHAIN_READS;

  const PAYER = `0x${"a1".repeat(20)}`;
  const PAYEE = `0x${"b2".repeat(20)}`;
  const OTHER = `0x${"c3".repeat(20)}`;
  const HASH = (n: number) => `0x${String(n).padStart(64, "0")}`;
  const topic = (a: string) => `0x${a.slice(2).padStart(64, "0")}`;
  /** 成功した送金・失敗した取引。ほかの hash は鎖に無い。 */
  const receipt = (hash: string, status: "0x1" | "0x0") => ({
    transactionHash: hash, transactionIndex: "0x0", blockHash: HASH(9), blockNumber: "0x10", from: OTHER, to: OTHER, contractAddress: null, cumulativeGasUsed: "0x1", gasUsed: "0x1", effectiveGasPrice: "0x1", logsBloom: "0x", type: "0x2", status,
    logs: [{ address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", topics: ["0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef", topic(PAYER), topic(PAYEE)], data: "0x2710", blockHash: HASH(9), blockNumber: "0x10", logIndex: "0x0", transactionHash: hash, transactionIndex: "0x0", removed: false }],
  });
  const onChain: Record<string, unknown> = { [HASH(1)]: receipt(HASH(1), "0x1"), [HASH(2)]: receipt(HASH(2), "0x0") };

  test("取引と合う報告だけが、鍵の id の横に残る。合わない報告は 422 で、行は無い", async () => {
    const { createApiKey } = await import("@/lib/db/api-keys");
    const { getDb } = await import("@/lib/db/client");
    const { POST } = await import("@/app/api/v1/payments/x402/route");
    const { SAFE_PAY_KEEPS } = await import("@/lib/docs/safe-pay-page-text");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE api_keys, x402_payments CASCADE`);
    const { key } = await createApiKey({ name: "x402-report-kept" });
    const [{ id: keyId }] = (await db.execute(sql`SELECT id::text AS id FROM api_keys`)) as unknown as { id: string }[];
    const rows = async () => ((await db.execute(sql`SELECT to_jsonb(p) AS row FROM x402_payments p`)) as unknown as { row: Record<string, unknown> }[]).map((r) => r.row);
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      assert.ok(url.startsWith("https://rpc.example"), `外へ出ない: ${url}`);
      const { id, method, params } = JSON.parse(String(init!.body));
      const result = method === "eth_getTransactionReceipt" ? (onChain[params[0]] ?? null) : { number: "0x10", timestamp: "0x65000000", transactions: [] };
      return Response.json({ jsonrpc: "2.0", id, result });
    };
    const NONCE = `0x${"7e".repeat(32)}`;
    const send = async (over: Record<string, string>, auth: Record<string, string> = { authorization: `Bearer ${key}` }) => {
      const body = { wallet: PAYER, txHash: HASH(1), amount: "10000", network: "base", resource: "https://seller.example/v1/quote?q=1", authNonce: NONCE, source: "sdk", ...over };
      const res = await POST(new NextRequest("http://localhost/api/v1/payments/x402", { method: "POST", headers: { "content-type": "application/json", ...auth }, body: JSON.stringify(body) }));
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };
    try {
      assert.equal((await send({}, {})).status, 401);
      for (const [over, reason] of [
        [{ wallet: OTHER.replace("c3", "d4") }, "wallet_mismatch"], [{ txHash: HASH(2) }, "tx_not_success"], [{ txHash: HASH(3) }, "tx_not_found"], [{ network: "polygon" }, "unsupported_network"],
      ] as const) {
        const r = await send(over);
        assert.deepEqual([r.status, r.body.error, r.body.reason], [422, "attestation_unverifiable", reason]);
      }
      assert.deepEqual(await rows(), [], "通らない報告は残らない");
      assert.equal((await send({})).status, 201);
      const kept = await rows();
      assert.equal(kept.length, 1);
      assert.deepEqual(
        [kept[0]!.wallet, kept[0]!.payee, kept[0]!.tx_hash, kept[0]!.amount, kept[0]!.network, kept[0]!.resource, kept[0]!.api_key_id],
        [PAYER, PAYEE, HASH(1), "10000", "base", "https://seller.example/v1/quote?q=1", keyId],
      );
      assert.ok(!JSON.stringify(kept[0]).includes(NONCE.slice(2)), "nonce は残らない");
    } finally {
      globalThis.fetch = realFetch;
    }
    assert.match(SAFE_PAY_KEEPS.join("\n"), /With an apiKey, vet402 checks the report against the transaction on Base\. A report that passes is kept, except the nonce, next to the id of that key\. One that does not pass is refused and not stored\. Without an apiKey the route answers 401 and stores none of it\./);
  });
}
