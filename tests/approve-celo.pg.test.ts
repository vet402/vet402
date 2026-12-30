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
import { approvalChainFor } from "../src/lib/approve/networks";
import { handleApprovalSign } from "../src/lib/approve/handle-sign";
import { handleApprovalWalletCheck } from "../src/lib/approve/handle-wallet-check";
import { loadApprovalVet402Record } from "../src/lib/approve/vet402-record";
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
    await db.execute(sql`TRUNCATE purchase_receipts, x402_l1_purchases, x402_endpoints CASCADE`);
    for (const [id, network, day] of [[BASE_LISTING, "eip155:8453", "01"], [CELO_LISTING, CELO, "02"]] as const) {
      await db.execute(sql`INSERT INTO x402_endpoints (id, source, resource_key, resource_url, canonical_url, method, status, network, resource_id, first_seen_at)
        VALUES (${id}::uuid, ${`t${day}`}, 'api.example.org/weather', ${URL_}, ${URL_}, 'GET', 'active', ${network}, ${resourceId("GET", URL_)}, ${`2026-11-${day}T00:00:00Z`}::timestamptz)`);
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
      const { readApprovalWalletCode } = await import("../src/lib/approve/wallet-code");
      const created = await create();
      const row = await stored(created.approval_id);
      const signer = privateKeyToAccount(generatePrivateKey());
      const action_token = (await issueApprovalActionToken(db as never, created.approval_id))!;
      const deps = { readWalletCode: readApprovalWalletCode, readUsdcAnswer: async () => "accepted" as const };
      const send = async (over: { base?: boolean }) => {
        const data = buildApprovalTypedData({ from: signer.address, payTo: row.payTo, amount: row.amount, nonce: row.eip3009Nonce!, serverTimeSec: Math.floor(Date.now() / 1000), ...(over.base ? {} : { chain: (await import("../src/lib/approve/networks")).APPROVAL_CELO }) });
        const signature = await signer.sign({ hash: hashTypedData(data as never) });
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

    await t.test("receipts on a Celo page are Celo purchases, also behind newer Base ones", async () => {
      const add = async (n: number, endpoint: string, network: string) => {
        const id = `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
        await db.execute(sql`INSERT INTO x402_l1_purchases (id, endpoint_id, status, network, pay_to, asset, amount_units, http_status_paid, payload_non_empty, tx_hash, payer, settlement_verified, attempted_at)
          VALUES (${id}::uuid, ${endpoint}::uuid, 'settled', ${network}, ${PAY_TO}, 'usdc', '10000', 200, true, ${`0x${String(n).padStart(64, "0")}`}, ${PAY_TO}, true, '2026-11-28T18:01:54Z'::timestamptz)`);
        await db.execute(sql`INSERT INTO purchase_receipts (receipt_sha256, purchase_id, state_sha256, issued_at, receipt_jcs, kid, sig)
          VALUES (${String(n).padStart(64, "a")}, ${id}::uuid, 's', now(), ${JSON.stringify({ purchase_id: id, network })}, 'k', 'sig')`);
        await new Promise((r) => setTimeout(r, 5));
        return id;
      };
      const celoId = await add(1, CELO_LISTING, CELO);
      const baseIds = [];
      for (let n = 2; n <= 8; n++) baseIds.push(await add(n, BASE_LISTING, "eip155:8453"));
      const shown = async (network?: string) => (await loadApprovalVet402Record(db as never, URL_, "GET", network))!.receipts.map((x) => x.purchase_id);
      assert.deepEqual(await shown(CELO), [celoId]);
      assert.deepEqual(await shown(), baseIds.slice(-5).reverse(), "Base keeps the five newest of the URL");
    });

    await t.test("the page offers a Base approval when the same listing is on Base", async () => {
      const created = await create();
      const { default: ApprovePage } = await import("../src/app/approve/[id]/page");
      const { default: ApproveWallet } = await import("../src/app/approve/[id]/ApproveWallet");
      type El = { type?: unknown; props?: { children?: unknown; baseListed?: boolean } };
      const walk = (x: unknown): El | null => {
        if (Array.isArray(x)) return x.map(walk).find(Boolean) ?? null;
        const e = x as El | null;
        return !e || typeof e !== "object" ? null : e.type === ApproveWallet ? e : walk(e.props?.children);
      };
      const prop = async () => {
        process.env.DATABASE_URL = TEST_DB;
        const el = walk(await ApprovePage({ params: Promise.resolve({ id: created.approval_id }) }));
        delete process.env.DATABASE_URL;
        return el!.props!.baseListed;
      };
      assert.equal(await prop(), true);
      await db.execute(sql`UPDATE x402_endpoints SET resource_id = 'gone', resource_key = 'gone' WHERE id = ${BASE_LISTING}::uuid`);
      assert.equal(await prop(), false);
    });

    await t.test("a row whose token is not its chain's USDC: the wallet check answers 503 and reads nothing", async () => {
      const created = await create();
      const action_token = (await issueApprovalActionToken(db as never, created.approval_id))!;
      await db.execute(sql`UPDATE payment_approval_requests SET asset = ${BASE_USDC} WHERE id = ${created.approval_id}`);
      const out = await handleApprovalWalletCheck(db as never, created.approval_id, { address: PAY_TO, action_token }, { readWalletCode: async () => assert.fail("not read") });
      assert.deepEqual(out, { status: 503, code: "unavailable" });
    });

    // ---- 同じ人・同じ買い物の、もう一方の網 ----
    const owner = privateKeyToAccount(generatePrivateKey());
    const plain = { readWalletCode: async () => undefined };
    const open = async (network: string, over: { url?: string; method?: string } = {}) => {
      const chain_ = approvalChainFor(network)!;
      return insertApprovalRequest(db as never, {
        status: "pending", listingUrl: over.url ?? URL_, method: over.method ?? "GET", network, asset: chain_.usdc, amount: AMOUNT, payTo: PAY_TO,
        accepted: network === CELO ? ACCEPT : BASE_ACCEPT, x402Version: 2, expiresAt: new Date(Date.now() + 900_000),
      });
    };
    const signed = async (id: string, by = owner) => {
      const row = await stored(id);
      const action_token = (await issueApprovalActionToken(db as never, id))!;
      const data = buildApprovalTypedData({ from: by.address, payTo: row.payTo, amount: row.amount, nonce: row.eip3009Nonce!, serverTimeSec: Math.floor(Date.now() / 1000), chain: approvalChainFor(row.network)! });
      return { signature: await by.sign({ hash: hashTypedData(data as never) }), authorization: data.message, action_token };
    };
    const press = async (id: string, by = owner, via: typeof db = db) => (await handleApprovalSign(via as never, id, await signed(id, by), plain)).code;
    const look = async (id: string, address = owner.address) =>
      (await handleApprovalWalletCheck(db as never, id, { address, action_token: (await issueApprovalActionToken(db as never, id))! }, plain)).code;
    const clean = () => db.execute(sql`TRUNCATE payment_approval_requests`);

    for (const [first, second] of [["eip155:8453", CELO], [CELO, "eip155:8453"]] as const) {
      await t.test(`signed on ${first}: the same payer cannot sign the same purchase on ${second} while that signature can pay`, async () => {
        await clean();
        const [a, b] = [await open(first), await open(second)];
        assert.equal(await look(b), "eoa");
        assert.equal(await press(a), "approved");
        assert.equal(await look(b), "other_chain_approval_live");
        assert.equal(await press(b), "other_chain_approval_live");
        assert.deepEqual([(await stored(b)).status, (await stored(b)).paymentHeaderValue], ["pending", null]);
        // 止めるのは、同じ財布・URL・method・別の網だけ。
        assert.equal(await press(b, privateKeyToAccount(generatePrivateKey())), "approved", "another payer");
        assert.equal(await press(await open(second, { url: `${URL_}/2` })), "approved", "another URL");
        assert.equal(await press(await open(second, { method: "POST" })), "approved", "another method");
        assert.equal(await press(await open(first)), "approved", "the same chain, as before");
        // 720 秒を過ぎた署名は、もう使えない。
        await db.execute(sql`UPDATE payment_approval_requests SET approved_at = now() - interval '715 seconds' WHERE network = ${first}`);
        const late = await open(second);
        assert.equal(await press(late), "other_chain_approval_live");
        await db.execute(sql`UPDATE payment_approval_requests SET approved_at = now() - interval '725 seconds' WHERE network = ${first}`);
        assert.equal(await look(late), "eoa");
        assert.equal(await press(late), "approved");
      });
    }

    // 同じ URL の、よくある書き方の違い。最後の1つは全部を重ねた物。
    const WRITTEN = `${URL_}?a=1&b=2`;
    const rewritten = (over: (u: URL) => string) => over(new URL(WRITTEN));
    const SPELLINGS = [
      rewritten((u) => `https://${u.host}${u.pathname}/${u.search}`),
      rewritten((u) => `https://${u.host.toUpperCase()}${u.pathname}${u.search}`),
      rewritten((u) => `https://${u.host}:443${u.pathname}${u.search}`),
      rewritten((u) => `https://${u.host}${u.pathname}?b=2&a=1`),
      rewritten((u) => `${u.href}#x`),
      rewritten((u) => `HTTPS://${u.host.toUpperCase()}.:443${u.pathname}/?b=2&a=1#x`),
    ];
    // 引数の数・同じ名前の繰り返し・% の書き方・国際化ドメイン。
    const TWELVE = Array.from({ length: 12 }, (_, i) => `p${i}=${i}`);
    const PAIRS = [
      [`${URL_}?${TWELVE.join("&")}`, `${URL_}?${[...TWELVE.slice(5).reverse(), ...TWELVE.slice(0, 5)].join("&")}`],
      [`${URL_}?id=1&id=2&b=2`, `${URL_}?id=2&b=2&id=1`],
      [`${URL_}/%7Euser?a=1`, `${URL_}/~user?a=1`],
      [`${URL_}/a(b),c:d?a=1`, `${URL_}/a%28b%29%2Cc%3Ad?a=1`],
      ["https://BÜCHER.example/w?a=1", "https://xn--bcher-kva.example/w?a=1"],
      ["https://bücher.example/w?a=1", "https://B%C3%BCCHER.example.:443/w/?a=1#x"],
    ] as const;
    const SAME = [...SPELLINGS.map((other) => [WRITTEN, other] as const), ...PAIRS];
    for (const [written, other] of SAME) {
      await t.test(`${written} and ${other} are the same purchase, whichever is signed first`, async () => {
        for (const [first, second] of [[written, other], [other, written]] as const) {
          for (const [one, two] of [["eip155:8453", CELO], [CELO, "eip155:8453"]] as const) {
            await clean();
            const [a, b] = [await open(one, { url: first }), await open(two, { url: second })];
            assert.equal(await press(a), "approved");
            assert.equal(await look(b), "other_chain_approval_live");
            assert.equal(await press(b), "other_chain_approval_live");
            assert.equal((await stored(a)).listingUrl, first, "the URL is kept as written");
            assert.equal(await press(await open(two, { url: `${written}0` })), "approved", "another query value is another purchase");
          }
        }
      });
    }

    await t.test("opened and signed on the other chain while this signature is being checked: this one stops", async () => {
      for (const [mine, theirs] of [[WRITTEN, SPELLINGS[0]!], [`${WRITTEN}#x`, WRITTEN], ...PAIRS, ...PAIRS.map(([x, y]) => [y, x] as const)] as const) {
        await clean();
        const id = await open("eip155:8453", { url: mine });
        const readWalletCode = async () => void assert.equal(await press(await open(CELO, { url: theirs })), "approved");
        assert.equal((await handleApprovalSign(db as never, id, await signed(id), { readWalletCode })).code, "other_chain_approval_live");
      }
    });

    await t.test("another purchase signed on the other chain while this signature is being checked: this one is approved", async () => {
      for (const times of [1, 2]) {
        await clean();
        const id = await open("eip155:8453", { url: WRITTEN });
        const readWalletCode = async () => {
          for (let i = 0; i < times; i++) assert.equal(await press(await open(CELO, { url: `${WRITTEN}&page=${i}` })), "approved");
          return undefined;
        };
        assert.equal((await handleApprovalSign(db as never, id, await signed(id), { readWalletCode })).code, "approved");
      }
    });

    await t.test("70,000 open requests for the same host on the other chain: the signature is saved, and the same purchase still stops", async () => {
      await clean();
      const [mine, again, theirs] = [await open("eip155:8453", { url: PAIRS[0][0] }), await open("eip155:8453", { url: PAIRS[0][0] }), await open(CELO, { url: PAIRS[0][1] })];
      await db.execute(sql`INSERT INTO payment_approval_requests (id, status, listing_url, method, network, asset, amount, pay_to, accepted, x402_version, expires_at)
        SELECT 'many-' || n, 'pending', ${URL_} || '?n=' || n, 'GET', ${CELO}, ${CELO_USDC}, ${AMOUNT}, ${PAY_TO}, '{}'::jsonb, 2, now() + interval '15 minutes' FROM generate_series(1, 70000) n`);
      assert.equal(await press(mine), "approved");
      assert.equal(await press(theirs), "other_chain_approval_live");
      assert.equal(await press(again), "approved", "the same chain, as before");
      await clean();
    });

    await t.test("signing does not wait for another payer's approved row on the other chain", async () => {
      await clean();
      const theirs = await open(CELO);
      assert.equal(await press(theirs, privateKeyToAccount(generatePrivateKey())), "approved");
      const mine = await open("eip155:8453");
      const body = await signed(mine);
      const [holder, signer] = [0, 1].map(() => postgres(TEST_DB, { max: 1 }));
      try {
        const via = drizzle(signer!, { schema });
        await via.execute(sql`SET lock_timeout = '2s'`);
        await drizzle(holder!, { schema }).transaction(async (tx) => {
          await tx.execute(sql`SELECT 1 FROM payment_approval_requests WHERE id = ${theirs} FOR UPDATE`);
          assert.equal((await handleApprovalSign(via as never, mine, body, plain)).code, "approved");
        });
      } finally {
        await Promise.all([holder!, signer!].map((c) => c.end({ timeout: 5 })));
      }
    });

    await t.test("both chains pressed at the same moment: one is approved and the other says why", async () => {
      const clients = [0, 1, 2].map(() => postgres(TEST_DB, { max: 1 }));
      const [hold, left, right] = clients.map((c) => drizzle(c, { schema }));
      try {
        for (let i = 0; i < SAME.length; i++) {
          await clean();
          const [one, two] = SAME[i % SAME.length]!;
          const ids = [await open("eip155:8453", { url: one }), await open(CELO, { url: two })];
          const bodies = [await signed(ids[0]!), await signed(ids[1]!)];
          let pressed!: Promise<{ code: string }[]>;
          // 両方の UPDATE が、互いの承認を見る前の見え方で始まるまで、行を押さえておく。
          await hold!.transaction(async (tx) => {
            await tx.execute(sql`SELECT 1 FROM payment_approval_requests FOR UPDATE`);
            pressed = Promise.all([left!, right!].map((via, n) => handleApprovalSign(via as never, ids[n]!, bodies[n], plain)));
            const giveUpAt = performance.now() + 5_000;
            for (let waiting = 0; waiting < 2; ) {
              if (performance.now() > giveUpAt) break; // 片方が UPDATE まで来なければ、下の照合で落とす。
              await new Promise((r) => setTimeout(r, 10));
              waiting = Number(((await db.execute(sql`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)) as unknown as { n: number }[])[0]!.n);
            }
          });
          assert.deepEqual((await pressed).map((x) => x.code).sort(), ["approved", "other_chain_approval_live"]);
          assert.equal((await Promise.all(ids.map(stored))).filter((x) => x.paymentHeaderValue).length, 1);
        }
        // 押さえずに、ただ同時に。
        for (let i = 0; i < 3 * SAME.length; i++) {
          await clean();
          const [one, two] = SAME[i % SAME.length]!;
          const ids = [await open("eip155:8453", { url: one }), await open(CELO, { url: two })];
          const bodies = [await signed(ids[0]!), await signed(ids[1]!)];
          const codes = await Promise.all([left!, right!].map(async (via, n) => (await handleApprovalSign(via as never, ids[n]!, bodies[n], plain)).code));
          assert.deepEqual(codes.sort(), ["approved", "other_chain_approval_live"]);
        }
      } finally {
        await Promise.all(clients.map((c) => c.end({ timeout: 5 })));
      }
    });

    await t.test("with no Celo row, a Base approval sends the same queries as before, and one more read only when its write changed nothing", async () => {
      await clean();
      const queries: string[] = [];
      const logged = drizzle(client, { schema, logger: { logQuery: (q) => void queries.push(q.trim().split(/\s+/)[0]!.toLowerCase()) } });
      const id = await open("eip155:8453");
      const body = await signed(id);
      const step = async (run: () => Promise<{ code: string }>) => {
        queries.length = 0;
        const { code } = await run();
        return [code, ...queries];
      };
      const check_ = () => handleApprovalWalletCheck(logged as never, id, { address: owner.address, action_token: body.action_token }, plain);
      const sign_ = () => handleApprovalSign(logged as never, id, body, plain);
      assert.deepEqual(await step(check_), ["eoa", "select"]);
      const twice = await Promise.all([sign_(), sign_()]);
      assert.deepEqual(twice.map((x) => x.code).sort(), ["approved", "not_pending"]);
      // 財布の確認の読み1、押すごとに読み1と書き1、書けなかった方だけ読み直し1。
      assert.deepEqual(queries.sort(), ["select", "select", "select", "select", "update", "update"]);
      assert.deepEqual(await step(sign_), ["already_approved", "select"]);
      assert.deepEqual(await step(check_), ["not_pending", "select"]);
      // 1回で通る時は、前と同じ2本。
      const once = await open("eip155:8453");
      const onceBody = await signed(once);
      assert.deepEqual(await step(() => handleApprovalSign(logged as never, once, onceBody, plain)), ["approved", "select", "update"]);
      // 読んだ後に却下・期限切れになった Base の行は、前と同じ not_pending。別の網のせいにしない。
      for (const change of [sql`status = 'rejected'`, sql`expires_at = now() - interval '1 second'`]) {
        const late = await open("eip155:8453");
        const lateBody = await signed(late);
        const readWalletCode = async () => void (await db.execute(sql`UPDATE payment_approval_requests SET ${change} WHERE id = ${late}`));
        assert.deepEqual(await handleApprovalSign(db as never, late, lateBody, { readWalletCode }), { status: 409, code: "not_pending" });
      }
    });

    // 同じ DB を使うほかの試験に、作り物の領収書と出品を残さない。
    await db.execute(sql`TRUNCATE purchase_receipts, x402_l1_purchases, x402_endpoints, payment_approval_requests CASCADE`);

    await t.test("Base's RPC was never asked", () => assert.deepEqual(baseAsked, []));
  });
}
