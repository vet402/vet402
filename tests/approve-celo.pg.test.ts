// 承認払いを Celo で端から端まで通す（2026-12-30）。Base の版は approve-real-wallet.pg.test.ts。
// 作成（本物の 402 の読み取り）→ 頁 → 財布を Celo へ → 署名 → 本物の route → DB → get_payment_approval → 標準の売り手の検証 → 使用済みの読み → 支払いの後の確認。
// 代役は4つ: 財布（MetaMask と同じ規則）・売り手の 402 の答え・vet402 の判定（ALLOW）・Celo の RPC。Base の RPC は罠（1回でも聞かれたら赤）。送金はしない。
// TEST_DATABASE_URL=… ./node_modules/.bin/tsx --test --test-force-exit tests/approve-celo.pg.test.ts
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
import { hashTypedData, verifyTypedData } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import * as schema from "../src/lib/db/schema";
import { __setDbForTests } from "../src/lib/db/client";
import { BASE_USDC, CELO_USDC } from "../src/lib/observatory/x402-payer";
import { resourceId } from "@/lib/ids/canonical";
import { diagnoseLive } from "../src/lib/diagnose/diagnose";
import { requestPaymentApproval } from "../src/lib/approve/request";
import { getApprovalById, insertApprovalRequest, issueApprovalActionToken } from "../src/lib/approve/store";
import { getPaymentApproval } from "../src/lib/approve/get";
import { buildApprovalTypedData } from "../src/lib/approve/typed-data";
import { KNOWN_DELEGATES } from "../src/lib/approve/known-delegates";
import { productionAfterPayAnswerDeps } from "../src/lib/after-pay/deps";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { metamaskLikeWallet, type MetaMaskLikeOptions } from "./helpers/metamask-wallet";
import { openApprovePage } from "./helpers/approve-page";

const TEST_DB = process.env.TEST_DATABASE_URL;
const URL_ = "https://api.example.org/weather";
const CELO = "eip155:42220";
const PAY_TO = "0x209693Bc6afc0C5328bA36FaF03C514EF312287C";
const AMOUNT = "10000";
const ACCEPT = { scheme: "exact", network: CELO, amount: AMOUNT, asset: CELO_USDC, payTo: PAY_TO, maxTimeoutSeconds: 60, extra: { name: "USDC", version: "2" } };
const BASE_ACCEPT = { ...ACCEPT, network: "eip155:8453", asset: BASE_USDC, extra: { name: "USD Coin", version: "2" } };
const BASE_LISTING = "00000000-0000-4000-8000-00000000ba5e";
const CELO_LISTING = "00000000-0000-4000-8000-00000000ce10";
const TX = `0x${"cd".repeat(32)}`;
const word = (v: bigint | string) => (typeof v === "bigint" ? v.toString(16) : v.slice(2).toLowerCase()).padStart(64, "0");

if (!TEST_DB) {
  test("approve on Celo (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  const client = postgres(TEST_DB, { max: 2 });
  const db = drizzle(client, { schema });
  const realFetch = globalThis.fetch;
  const saved = Object.fromEntries(["BASE_RPC_URL", "CELO_RPC_URL", "APPROVAL_CELO_ENABLED", "DATABASE_URL"].map((k) => [k, process.env[k]]));

  const chain = { code: "0x", balance: 1_000_000n, used: false, blockTime: 0, authDown: false, payer: PAY_TO, asked: [] as { method: string; to: string; data: string }[] };
  const answer = (m: { id: number; method: string; params?: unknown[] }) => {
    const call = (m.params?.[0] ?? {}) as { to?: string; data?: string };
    const data = String(call.data ?? "");
    chain.asked.push({ method: m.method, to: String(call.to ?? "").toLowerCase(), data });
    const ok = (result: unknown) => ({ jsonrpc: "2.0", id: m.id, result });
    if (m.method === "eth_chainId") return ok("0xa4ec");
    if (m.method === "eth_getCode") return ok(chain.code);
    if (m.method === "eth_blockNumber") return ok("0x100");
    if (m.method === "eth_getBlockByNumber") return ok({ number: "0x100", timestamp: `0x${chain.blockTime.toString(16)}`, hash: `0x${"11".repeat(32)}`, transactions: [] });
    if (m.method === "eth_getTransactionReceipt") {
      const log = { address: CELO_USDC.toLowerCase(), topics: ["0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef", `0x${word(chain.payer)}`, `0x${word(PAY_TO)}`], data: `0x${word(BigInt(AMOUNT))}`, logIndex: "0x0", blockNumber: "0x1", blockHash: `0x${"11".repeat(32)}`, transactionHash: TX, transactionIndex: "0x0", removed: false };
      return ok({ transactionHash: TX, transactionIndex: "0x0", blockNumber: "0x1", blockHash: `0x${"11".repeat(32)}`, from: `0x${"99".repeat(20)}`, to: CELO_USDC.toLowerCase(), status: "0x1", type: "0x2", gasUsed: "0x1", cumulativeGasUsed: "0x1", effectiveGasPrice: "0x1", contractAddress: null, logsBloom: `0x${"00".repeat(256)}`, logs: [log] });
    }
    if (m.method === "eth_call" && data.startsWith("0x70a08231")) return ok(`0x${word(chain.balance)}`);
    if (m.method === "eth_call" && data.startsWith("0xe94a0102") && !chain.authDown) return ok(`0x${word(chain.used ? 1n : 0n)}`);
    return { jsonrpc: "2.0", id: m.id, error: { code: -32603, message: "not answered here" } };
  };
  const baseAsked: string[] = [];
  const server = (reply: (m: never) => unknown) =>
    createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const body = JSON.parse(raw);
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(Array.isArray(body) ? body.map(reply as never) : reply(body as never)));
      });
    });
  const celoRpc = server(answer as never);
  const baseRpc = server(((m: { id: number; method: string }) => (baseAsked.push(m.method), { jsonrpc: "2.0", id: m.id, error: { code: -32603, message: "Base must not be asked" } })) as never);

  after(async () => {
    globalThis.fetch = realFetch;
    __setDbForTests(null);
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    celoRpc.close();
    baseRpc.close();
    await client.end({ timeout: 5 });
  });

  const seller = {
    not_in_catalog: false,
    recommendation: "ALLOW",
    verified_terms: { pay_to: PAY_TO, asset: CELO_USDC, amount: AMOUNT, decimals: 6, network: CELO, scheme: "exact" },
    verified_pay_to_by_network: [{ network: CELO, pay_to: PAY_TO }],
    as_of: "2026-12-30T00:00:00.000Z",
  };
  const ask = (network = "celo") =>
    requestPaymentApproval(db as never, {} as never, { url: URL_, network }, (async () => seller) as never, {
      readLive: (input) =>
        diagnoseLive({
          ...input,
          dbPresent: false,
          resolve: async () => [{ address: "93.184.216.34", family: 4 }],
          fetchImpl: (async () =>
            new Response("{}", { status: 402, headers: { "payment-required": Buffer.from(JSON.stringify({ x402Version: 2, resource: { url: URL_ }, accepts: [BASE_ACCEPT, ACCEPT] })).toString("base64") } })) as never,
        }),
      insert: insertApprovalRequest,
    });
  async function create() {
    process.env.APPROVAL_CELO_ENABLED = "true";
    const out = await ask();
    delete process.env.APPROVAL_CELO_ENABLED; // 開いた後は、どの段も旗が切れたまま通す。
    assert.ok(out.ok, JSON.stringify(out));
    return out;
  }
  const stored = async (id: string) => (await getApprovalById(db as never, id))!;
  async function openFor(id: string, wallet: Partial<MetaMaskLikeOptions> = {}) {
    const w = metamaskLikeWallet({ keys: [generatePrivateKey()], connected: true, chain: 8453, known: [1, 8453], ...wallet });
    const actionToken = (await issueApprovalActionToken(db as never, id))!;
    const row = await stored(id);
    const page = await openApprovePage({ id, network: row.network, payTo: row.payTo, amount: row.amount, eip3009Nonce: row.eip3009Nonce!, actionToken, expiresAtMs: row.expiresAt.getTime(), serverNowMs: Date.now() }, w.eth);
    return { w, page };
  }

  test("approve on Celo, from the seller's 402 to the check after payment", async (t) => {
    for (const s of [celoRpc, baseRpc]) await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    const celoUrl = `http://127.0.0.1:${(celoRpc.address() as AddressInfo).port}`;
    process.env.CELO_RPC_URL = celoUrl;
    process.env.BASE_RPC_URL = `http://127.0.0.1:${(baseRpc.address() as AddressInfo).port}`;
    delete process.env.APPROVAL_CELO_ENABLED;
    __setDbForTests(db);
    await db.execute(sql`TRUNCATE payment_approval_requests, ip_rate_limits`);
    // 同じ URL を Base と Celo の両方で載せる。Base の方が先に見つかる並びにしておく。
    await db.execute(sql`DELETE FROM x402_endpoints WHERE canonical_url = ${URL_}`);
    for (const [id, network, day] of [[BASE_LISTING, "eip155:8453", "01"], [CELO_LISTING, CELO, "02"]] as const) {
      await db.execute(sql`INSERT INTO x402_endpoints (id, resource_key, resource_url, canonical_url, method, status, network, resource_id, first_seen_at)
        VALUES (${id}::uuid, ${id}, ${URL_}, ${URL_}, 'GET', 'active', ${network}, ${resourceId("GET", URL_)}, ${`2026-11-${day}T00:00:00Z`}::timestamptz)`);
    }
    const sign = await import("../src/app/api/approve/[id]/sign/route");
    const check = await import("../src/app/api/approve/[id]/wallet-check/route");
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const m = /^\/api\/approve\/([^/]+)\/(sign|wallet-check)$/.exec(String(input));
      if (!m) return realFetch(input, init);
      const headers = new Headers(init?.headers);
      headers.set("origin", "https://vet402.com");
      const request = new NextRequest(`https://vet402.com${String(input)}`, { method: "POST", headers, body: String(init?.body) });
      return (m[2] === "sign" ? sign : check).POST(request, { params: Promise.resolve({ id: decodeURIComponent(m[1]!) }) });
    }) as typeof fetch;

    await t.test("flag off: nothing is stored", async () => {
      const out = await ask();
      assert.deepEqual(out.ok ? null : out.codes, ["unsupported_network"]);
      const [{ n }] = (await db.execute(sql`SELECT count(*)::int AS n FROM payment_approval_requests`)) as unknown as { n: number }[];
      assert.equal(n, 0);
    });

    await t.test("opened with the flag on, then every later step works with the flag off", async () => {
      const created = await create();
      const row = await stored(created.approval_id);
      assert.deepEqual([row.network, row.asset, row.amount, row.payTo], [CELO, CELO_USDC, AMOUNT, PAY_TO.toLowerCase()]);

      // 頁（サーバー側の部品）
      const { default: ApprovePage, generateMetadata } = await import("../src/app/approve/[id]/page");
      const { renderToStaticMarkup } = await import("react-dom/server");
      const params = Promise.resolve({ id: created.approval_id });
      // 頁の読みは DATABASE_URL の有無を先に見る。描く間だけ、守りを通した試験用の DB を入れる。
      process.env.DATABASE_URL = TEST_DB;
      const html = renderToStaticMarkup(await ApprovePage({ params })).replaceAll("&#x27;", "'");
      assert.match(html, /Amount \(USDC on Celo\)/);
      assert.match(html, /This page moves the wallet to Celo for you\./);
      assert.doesNotMatch(html, /\bBase\b/);
      assert.doesNotMatch(html, /href="\/check\?/);
      assert.match(String((await generateMetadata({ params })).description), /one Celo USDC payment/);
      assert.ok(html.includes(`href="/observatory/e/${CELO_LISTING}"`), "the record of the Celo listing");
      assert.ok(!html.includes(BASE_LISTING), "the record of the Base listing of the same URL");
      delete process.env.DATABASE_URL;

      const { w, page } = await openFor(created.approval_id);
      chain.payer = w.addresses[0]!;
      await page.until(() => page.button("Approve payment")?.disabled === false, "Approve enabled");
      await page.press("Approve payment");
      await page.until(() => page.text().includes("Approved.") || page.alertText() !== null, "an answer");
      assert.equal(page.alertText(), null);
      assert.deepEqual([w.windows, w.chain()], [["add_network", "signature"], 42220]);
      await page.close();
      const balances = chain.asked.filter((a) => a.data.startsWith("0x70a08231"));
      assert.ok(balances.length > 0 && balances.every((b) => b.to === CELO_USDC.toLowerCase()));

      const handed = await getPaymentApproval(db as never, created.approval_id, created.retrieval_token);
      assert.ok(handed !== "missing" && handed.payment_header);
      const payload = JSON.parse(Buffer.from(handed.payment_header.value, "base64").toString("utf8"));
      assert.deepEqual(payload.accepted, ACCEPT);
      const matched = new x402ResourceServer().findMatchingRequirements([BASE_ACCEPT, ACCEPT] as never, payload);
      assert.deepEqual(matched, ACCEPT);
      const facilitator = {
        getAddresses: () => ["0x0000000000000000000000000000000000000001"],
        readContract: async () => 0n,
        verifyTypedData: (a: Parameters<typeof verifyTypedData>[0]) => verifyTypedData(a),
        getCode: async ({ address }: { address: string }) => (address.toLowerCase() === CELO_USDC.toLowerCase() ? "0x60" : undefined),
      } as never;
      const verified = await new ExactEvmScheme(facilitator).verify(payload, matched!, undefined, { simulate: false } as never);
      assert.equal(verified.isValid, true, JSON.stringify(verified));
      assert.equal(verified.payer?.toLowerCase(), w.addresses[0]);

      // 使用済みの読み。読み手は本番の物（差し替えない）。
      const now = Math.floor(Date.now() / 1000);
      const again = async (state: Partial<typeof chain>) => {
        Object.assign(chain, { used: false, authDown: false, blockTime: now }, state);
        chain.asked.length = 0;
        const out = await getPaymentApproval(db as never, created.approval_id, created.retrieval_token);
        assert.ok(out !== "missing" && out.payment_header === null);
        return out.next_action;
      };
      assert.equal((await again({})).reason_code, "authorization_unused_live");
      const read = chain.asked.find((a) => a.data.startsWith("0xe94a0102"))!;
      assert.equal(read.to, CELO_USDC.toLowerCase());
      assert.equal(read.data.slice(10), word(w.addresses[0]!) + row.eip3009Nonce!.slice(2));
      assert.equal((await again({ authDown: true, blockTime: now + 86_400 })).reason_code, "authorization_unreadable");
      delete process.env.CELO_RPC_URL;
      assert.equal((await again({ blockTime: now + 86_400 })).reason_code, "authorization_unreadable");
      assert.equal(chain.asked.length, 0);
      process.env.CELO_RPC_URL = celoUrl;
      const expired = await again({ blockTime: now + 86_400 });
      assert.deepEqual([expired.reason_code, expired.mcp_tool, expired.mcp_args], ["authorization_unused_expired", "request_payment_approval", { url: URL_, method: "GET", network: CELO }]);
      const used = await again({ used: true });
      assert.deepEqual([used.reason_code, used.mcp_tool], ["authorization_used", "check_after_payment"]);

      // 支払いの後の確認: 案内の引数をそのまま渡し、Celo のレシートを読む。
      const { runCheckAfterPayment } = await import("../src/lib/mcp/tools");
      const payment_response = Buffer.from(JSON.stringify({ success: true, network: CELO, transaction: TX, payer: w.addresses[0] })).toString("base64");
      chain.asked.length = 0;
      const after_ = JSON.stringify(await runCheckAfterPayment({ ...(used.mcp_args as { url: string }), payment_response }, productionAfterPayAnswerDeps()!));
      assert.ok(chain.asked.some((a) => a.method === "eth_getTransactionReceipt"), after_);
      assert.match(after_, /"network":"eip155:42220"/);
      assert.match(after_, /"(status|chain_status|receipt_status)":"confirmed"/, after_);
      assert.ok(after_.toLowerCase().includes(CELO_USDC.toLowerCase()), after_);
    });

    await t.test("a Base signature, a delegated account and a missing CELO_RPC_URL leave the Celo request pending with no header", async () => {
      const { handleApprovalSign } = await import("../src/lib/approve/handle-sign");
      const { readApprovalWalletCode } = await import("../src/lib/approve/wallet-code");
      const created = await create();
      const row = await stored(created.approval_id);
      const owner = privateKeyToAccount(generatePrivateKey());
      const action_token = (await issueApprovalActionToken(db as never, created.approval_id))!;
      const deps = { readWalletCode: readApprovalWalletCode, readUsdcAnswer: async () => "accepted" as const };
      const send = async (over: { base?: boolean }) => {
        const data = buildApprovalTypedData({ from: owner.address, payTo: row.payTo, amount: row.amount, nonce: row.eip3009Nonce!, serverTimeSec: Math.floor(Date.now() / 1000), ...(over.base ? {} : { chain: (await import("../src/lib/approve/networks")).APPROVAL_CELO }) });
        const signature = await owner.sign({ hash: hashTypedData(data as never) });
        const out = await handleApprovalSign(db as never, created.approval_id, { signature, authorization: data.message, action_token }, deps);
        const after_ = await stored(created.approval_id);
        assert.deepEqual([after_.status, after_.paymentHeaderValue], ["pending", null], out.code);
        return out.code;
      };
      assert.equal(await send({ base: true }), "signature_mismatch");
      chain.code = `0xef0100${KNOWN_DELEGATES[0]!.address.slice(2).toLowerCase()}`;
      assert.equal(await send({}), "eip7702_delegated_wallet");
      chain.code = "0x";
      delete process.env.CELO_RPC_URL;
      assert.equal(await send({}), "wallet_code_unreadable");
      process.env.APPROVAL_CELO_ENABLED = "true";
      await assert.rejects(ask(), /celo_rpc_unset/);
      delete process.env.APPROVAL_CELO_ENABLED;
      process.env.CELO_RPC_URL = celoUrl;
    });

    await t.test("Base's RPC was never asked", () => assert.deepEqual(baseAsked, []));
  });
}
