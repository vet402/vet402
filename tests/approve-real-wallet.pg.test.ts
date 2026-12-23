// 承認払いを端から端まで通す（2026-12-23）。
// 作成（本物の 402 の読み取り）→ 接続 → Base へ切り替え → 署名 → 本物の route → DB → get_payment_approval → ヘッダ → 標準の売り手（@x402/core・@x402/evm）の検証。
// 代役は4つだけ: 財布（MetaMask と同じ規則）・売り手の 402 の答え・vet402 の判定（ALLOW）・Base の RPC（コードと残高の読み）。送金はしない。
// TEST_DATABASE_URL=… ./node_modules/.bin/tsx --test --test-force-exit tests/approve-real-wallet.pg.test.ts
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { NextRequest } from "next/server";
import { x402ResourceServer } from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/facilitator";
import { ExactEvmSchemeV1 } from "@x402/evm/exact/v1/facilitator";
import { verifyTypedData } from "viem";
import { generatePrivateKey } from "viem/accounts";
import * as schema from "../src/lib/db/schema";
import { __setDbForTests } from "../src/lib/db/client";
import { BASE_USDC } from "../src/lib/observatory/x402-payer";
import { diagnoseLive } from "../src/lib/diagnose/diagnose";
import { requestPaymentApproval } from "../src/lib/approve/request";
import { getApprovalById, insertApprovalRequest, issueApprovalActionToken } from "../src/lib/approve/store";
import { getPaymentApproval } from "../src/lib/approve/get";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { metamaskLikeWallet, type MetaMaskLikeOptions } from "./helpers/metamask-wallet";
import { openApprovePage } from "./helpers/approve-page";

const TEST_DB = process.env.TEST_DATABASE_URL;
const URL_ = "https://api.example.org/weather";
const PAY_TO = "0x209693Bc6afc0C5328bA36FaF03C514EF312287C";
const AMOUNT = "10000";
const V2_ACCEPT = {
  scheme: "exact",
  network: "eip155:8453",
  amount: AMOUNT,
  asset: BASE_USDC,
  payTo: PAY_TO,
  maxTimeoutSeconds: 60,
  extra: { name: "USD Coin", version: "2" },
};

if (!TEST_DB) {
  test("approve with a MetaMask-like wallet (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  const client = postgres(TEST_DB, { max: 2 });
  const db = drizzle(client, { schema });
  const realFetch = globalThis.fetch;

  // Base の RPC の代役。code と balance は試験ごとに替える。
  const chain = { code: "0x", balance: 1_000_000n };
  const rpc = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const answer = (m: { id: number; method: string }) => ({
        jsonrpc: "2.0",
        id: m.id,
        result: m.method === "eth_getCode" ? chain.code : m.method === "eth_chainId" ? "0x2105" : `0x${chain.balance.toString(16).padStart(64, "0")}`,
      });
      const body = JSON.parse(raw);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(Array.isArray(body) ? body.map(answer) : answer(body)));
    });
  });

  after(async () => {
    globalThis.fetch = realFetch;
    __setDbForTests(null);
    rpc.close();
    await client.end({ timeout: 5 });
  });

  /** ページの fetch を、本物の route の関数へ渡す。 */
  async function routeFetches() {
    const sign = await import("../src/app/api/approve/[id]/sign/route");
    const check = await import("../src/app/api/approve/[id]/wallet-check/route");
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      const m = /^\/api\/approve\/([^/]+)\/(sign|wallet-check)$/.exec(path);
      if (!m) return realFetch(input, init);
      const headers = new Headers(init?.headers);
      headers.set("origin", "https://vet402.com");
      const request = new NextRequest(`https://vet402.com${path}`, { method: "POST", headers, body: String(init?.body) });
      return (m[2] === "sign" ? sign : check).POST(request, { params: Promise.resolve({ id: decodeURIComponent(m[1]!) }) });
    }) as typeof fetch;
  }

  async function create(answer: () => Response) {
    const seller = {
      not_in_catalog: false,
      recommendation: "ALLOW",
      verified_terms: { pay_to: PAY_TO, asset: BASE_USDC, amount: AMOUNT, decimals: 6, network: "eip155:8453", scheme: "exact" },
      as_of: "2026-12-23T00:00:00.000Z",
    };
    const out = await requestPaymentApproval(db as never, {} as never, { url: URL_ }, (async () => seller) as never, {
      readLive: (input) =>
        diagnoseLive({ ...input, dbPresent: false, resolve: async () => [{ address: "93.184.216.34", family: 4 }], fetchImpl: (async () => answer()) as never }),
      insert: insertApprovalRequest,
    });
    assert.ok(out.ok, JSON.stringify(out));
    return out;
  }

  async function openFor(id: string, wallet: Partial<MetaMaskLikeOptions> = {}) {
    const w = metamaskLikeWallet({ keys: [generatePrivateKey()], ...wallet });
    const actionToken = (await issueApprovalActionToken(db as never, id))!;
    const row = (await getApprovalById(db as never, id))!;
    const page = await openApprovePage(
      { id, payTo: row.payTo, amount: row.amount, eip3009Nonce: row.eip3009Nonce!, actionToken, expiresAtMs: row.expiresAt.getTime(), serverNowMs: Date.now() },
      w.eth,
    );
    return { w, page };
  }

  /** 標準の facilitator の検証。チェーンの模擬だけ外す（本物の USDC での模擬は scripts/check-approval-on-base.ts）。 */
  const facilitatorSigner = {
    getAddresses: () => ["0x0000000000000000000000000000000000000001"],
    readContract: async () => 0n,
    verifyTypedData: (a: Parameters<typeof verifyTypedData>[0]) => verifyTypedData(a),
    getCode: async ({ address }: { address: string }) => (address.toLowerCase() === BASE_USDC.toLowerCase() ? "0x60" : undefined),
  } as never;

  test("approve with a MetaMask-like wallet, from the seller's 402 to the seller's own verification", async (t) => {
    await new Promise<void>((r) => rpc.listen(0, "127.0.0.1", r));
    process.env.BASE_RPC_URL = `http://127.0.0.1:${(rpc.address() as AddressInfo).port}`;
    __setDbForTests(db);
    await db.execute(sql`TRUNCATE payment_approval_requests`);
    await routeFetches();

    await t.test("x402 v2 seller: the header matches the seller's own requirements field by field and verifies", async () => {
      const required = { x402Version: 2, resource: { url: URL_ }, accepts: [V2_ACCEPT] };
      const created = await create(
        () => new Response("{}", { status: 402, headers: { "payment-required": Buffer.from(JSON.stringify(required)).toString("base64") } }),
      );
      const { w, page } = await openFor(created.approval_id);
      await page.press("Connect wallet");
      await page.until(() => page.button("Approve payment")?.disabled === false, "Approve enabled");
      await page.press("Approve payment");
      await page.until(() => page.text().includes("Approved."), "approved");
      assert.deepEqual(w.windows, ["connect", "network", "signature"]);
      await page.close();

      const got = await getPaymentApproval(db as never, created.approval_id, created.retrieval_token);
      assert.ok(got !== "missing" && got.payment_header);
      assert.equal(got.payment_header.name, "PAYMENT-SIGNATURE");
      const payload = JSON.parse(Buffer.from(got.payment_header.value, "base64").toString("utf8"));
      assert.deepEqual(payload.accepted, V2_ACCEPT);
      const matched = new x402ResourceServer().findMatchingRequirements([V2_ACCEPT] as never, payload);
      assert.ok(matched, "the standard seller finds no matching payment requirements");
      const verified = await new ExactEvmScheme(facilitatorSigner).verify(payload, matched, undefined, { simulate: false } as never);
      assert.equal(verified.isValid, true, JSON.stringify(verified));
      assert.equal(verified.payer?.toLowerCase(), w.addresses[0]);

      const again = await getPaymentApproval(db as never, created.approval_id, created.retrieval_token, { readAuthorization: async () => null });
      assert.equal(again !== "missing" && again.payment_header, null, "the header is handed out once");
    });

    await t.test("x402 v1 seller: the header is X-PAYMENT in the v1 shape and verifies", async () => {
      const v1 = { scheme: "exact", network: "base", maxAmountRequired: AMOUNT, asset: BASE_USDC, payTo: PAY_TO, resource: URL_, description: "", mimeType: "application/json", maxTimeoutSeconds: 60, extra: { name: "USD Coin", version: "2" } };
      const created = await create(() => Response.json({ x402Version: 1, accepts: [v1] }, { status: 402 }));
      const { page } = await openFor(created.approval_id, { connected: true });
      await page.until(() => page.button("Approve payment")?.disabled === false, "Approve enabled");
      await page.press("Approve payment");
      await page.until(() => page.text().includes("Approved."), "approved");
      await page.close();
      const got = await getPaymentApproval(db as never, created.approval_id, created.retrieval_token);
      assert.ok(got !== "missing" && got.payment_header);
      assert.equal(got.payment_header.name, "X-PAYMENT");
      const payload = JSON.parse(Buffer.from(got.payment_header.value, "base64").toString("utf8"));
      assert.equal(payload.x402Version, 1);
      assert.equal(payload.network, "base");
      const facilitator = new ExactEvmSchemeV1(facilitatorSigner) as unknown as { verify(...args: unknown[]): Promise<{ isValid: boolean }> };
      const verified = await facilitator.verify(payload, v1, undefined, { simulate: false });
      assert.equal(verified.isValid, true, JSON.stringify(verified));
    });

    await t.test("the database keeps the request pending when the account is delegated or short of USDC", async () => {
      const created = await create(() => Response.json({ x402Version: 2, accepts: [V2_ACCEPT] }, { status: 402 }));
      chain.code = `0xef0100${"22".repeat(20)}`;
      const { w, page } = await openFor(created.approval_id, { connected: true });
      await page.until(() => page.alertText() !== null, "alert");
      assert.match(page.alertText()!, /EIP-7702/);
      chain.code = "0x";
      chain.balance = 9_999n;
      await page.press("Check again");
      await page.until(() => /enough USDC/.test(page.alertText() ?? ""), "not funded");
      assert.equal(page.button("Approve payment")!.disabled, true);
      assert.deepEqual(w.windows, []);
      assert.equal((await getApprovalById(db as never, created.approval_id))?.status, "pending");
      chain.balance = 10_000n;
      await page.press("Check again");
      await page.until(() => page.button("Approve payment")?.disabled === false, "Approve enabled at the exact amount");
      await page.close();
    });
  });

}
