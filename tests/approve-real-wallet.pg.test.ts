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
import { encodeErrorResult, getAddress, hashTypedData, parseAbi, recoverAddress, verifyTypedData } from "viem";
import { KNOWN_DELEGATES } from "../src/lib/approve/known-delegates";
import { generatePrivateKey } from "viem/accounts";
import * as schema from "../src/lib/db/schema";
import { __setDbForTests } from "../src/lib/db/client";
import { BASE_USDC } from "../src/lib/observatory/x402-payer";
import { diagnoseLive } from "../src/lib/diagnose/diagnose";
import { requestPaymentApproval } from "../src/lib/approve/request";
import { getApprovalById, insertApprovalRequest, issueApprovalActionToken, withholdPaymentHeader } from "../src/lib/approve/store";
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
  const chain: { code: string; balance: bigint | null; usdc: "ok" | "invalid" | "short" | "down" | "null"; onUsdc: () => void } = { code: "0x", balance: 1_000_000n, usdc: "ok", onUsdc: () => {} };
  /** transferWithAuthorization（v, r, s）の selector。署名の後に vet402 が本物の USDC へ聞く呼び出し。 */
  const TRANSFER = "0xe3ee160e";
  const usdcAsked: string[] = [];
  const revert = (reason: string) => ({ code: 3, message: `execution reverted: ${reason}`, data: encodeErrorResult({ abi: parseAbi(["error Error(string)"]), args: [reason] }) });
  const rpc = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const answer = (m: { id: number; method: string; params?: unknown[] }) => {
        if (m.method === "eth_getCode") return { jsonrpc: "2.0", id: m.id, result: chain.code };
        const data = String((m.params?.[0] as { data?: string } | undefined)?.data ?? "");
        if (m.method === "eth_call" && data.startsWith(TRANSFER)) {
          usdcAsked.push(data);
          chain.onUsdc();
          if (chain.usdc === "down") return { jsonrpc: "2.0", id: m.id, error: { code: -32603, message: "upstream timed out" } };
          if (chain.usdc === "null") return { jsonrpc: "2.0", id: m.id, result: null };
          if (chain.usdc === "ok") return { jsonrpc: "2.0", id: m.id, result: "0x" };
          return { jsonrpc: "2.0", id: m.id, error: revert(chain.usdc === "invalid" ? "FiatTokenV2: invalid signature" : "ERC20: transfer amount exceeds balance") };
        }
        if (m.method === "eth_chainId") return { jsonrpc: "2.0", id: m.id, result: "0x2105" };
        if (chain.balance === null) return { jsonrpc: "2.0", id: m.id, error: { code: 3, message: "balance unreadable" } };
        return { jsonrpc: "2.0", id: m.id, result: `0x${chain.balance.toString(16).padStart(64, "0")}` };
      };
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

  const v2Answer = (accept: Record<string, unknown>) => () =>
    new Response("{}", {
      status: 402,
      headers: { "payment-required": Buffer.from(JSON.stringify({ x402Version: 2, resource: { url: URL_ }, accepts: [accept] })).toString("base64") },
    });

  /** 接続済みの財布で、開いて承認するまで。 */
  async function approveWith(id: string, wallet: Partial<MetaMaskLikeOptions> = {}) {
    const opened = await openFor(id, { connected: true, ...wallet });
    await opened.page.until(() => opened.page.button("Approve payment")?.disabled === false, "Approve enabled");
    await opened.page.press("Approve payment");
    await opened.page.until(() => opened.page.text().includes("Approved.") || opened.page.alertText() !== null, "an answer");
    return opened;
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
    // 回数の枠も消す。残すと、1 分に何度も流した時に "Too many tries" で落ちる。
    await db.execute(sql`TRUNCATE payment_approval_requests, ip_rate_limits`);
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

    await t.test("v2 seller that writes more fields in its accept: all of them go back, and the standard seller matches", async () => {
      // 2026-12-23 に本番で1件（relayrace.info）見つけた形。
      const wide = { ...V2_ACCEPT, resource: URL_, description: "天気", mimeType: "application/json", maxAmountRequired: AMOUNT, outputSchema: { input: { type: "http", method: "GET" }, output: null } };
      const created = await create(v2Answer(wide));
      const { page } = await approveWith(created.approval_id);
      assert.equal(page.alertText(), null);
      await page.close();
      const got = await getPaymentApproval(db as never, created.approval_id, created.retrieval_token);
      assert.ok(got !== "missing" && got.payment_header);
      const payload = JSON.parse(Buffer.from(got.payment_header.value, "base64").toString("utf8"));
      assert.deepEqual(payload.accepted, wide);
      const matched = new x402ResourceServer().findMatchingRequirements([wide] as never, payload);
      assert.ok(matched, "the standard seller finds no matching payment requirements");
      assert.equal((await new ExactEvmScheme(facilitatorSigner).verify(payload, matched, undefined, { simulate: false } as never)).isValid, true);
    });

    await t.test("a wallet that signs with v 0/1: the header carries the form USDC accepts and checksummed addresses", async () => {
      const created = await create(v2Answer(V2_ACCEPT));
      const { w, page } = await approveWith(created.approval_id, { zeroV: true });
      assert.equal(page.alertText(), null);
      await page.close();
      const got = await getPaymentApproval(db as never, created.approval_id, created.retrieval_token);
      assert.ok(got !== "missing" && got.payment_header);
      const { signature, authorization } = JSON.parse(Buffer.from(got.payment_header.value, "base64").toString("utf8")).payload;
      assert.match(signature, /(1b|1c)$/);
      assert.equal(authorization.from, getAddress(w.addresses[0]!));
      assert.equal(authorization.to, getAddress(PAY_TO));
      assert.notEqual(authorization.from, w.addresses[0]);
    });

    await t.test("an unreadable balance does not stop the person", async () => {
      chain.balance = null;
      const created = await create(v2Answer(V2_ACCEPT));
      const { page } = await approveWith(created.approval_id);
      assert.match(page.text(), /Approved\./);
      await page.close();
      chain.balance = 1_000_000n;
    });

    await t.test("a wallet window left open too long: its own sentence, the request stays open, and a second press approves", async () => {
      const created = await create(v2Answer(V2_ACCEPT));
      let late = true;
      const realNow = Date.now;
      const { page } = await approveWith(created.approval_id, {
        whileSigning: () => {
          if (late) Date.now = () => realNow() + 500_000;
          late = false;
        },
      });
      Date.now = realNow;
      assert.match(page.alertText()!, /stayed open too long/);
      assert.equal((await getApprovalById(db as never, created.approval_id))?.status, "pending");
      await page.press("Approve payment");
      await page.until(() => page.text().includes("Approved."), "approved");
      await page.close();
    });

    await t.test("a header with too little time left is never handed out, to one caller or to two at once", async () => {
      const created = await create(v2Answer(V2_ACCEPT));
      await (await approveWith(created.approval_id)).page.close();
      const at = (sec: number) => ({ nowSec: () => Math.floor(Date.now() / 1000) + sec, readAuthorization: async () => ({ used: false, blockTimestamp: Math.floor(Date.now() / 1000) }) });
      const ask = (sec: number) => getPaymentApproval(db as never, created.approval_id, created.retrieval_token, at(sec));
      const short = await ask(560);
      assert.ok(short !== "missing" && short.payment_header === null);
      assert.equal(short.next_action.reason_code, "authorization_ran_out_unreturned");
      // 1 回断ったら、時計がどう読めても二度と渡さない。答えも変わらない。
      const back = await ask(0);
      assert.equal(back !== "missing" && back.payment_header, null);
      const again = await ask(560);
      assert.equal(again !== "missing" && again.next_action.reason_code, "authorization_ran_out_unreturned");

      // 同時に来た時: ヘッダが出たなら、もう一方は「作り直してよい」と言わない。
      for (let i = 0; i < 12; i++) {
        const c = await create(v2Answer(V2_ACCEPT));
        await db.execute(sql`UPDATE payment_approval_requests SET status = 'approved', approved_at = now(), payer_address = ${PAY_TO.toLowerCase()}, header_clear_at = now() + interval '10 minutes',
          payment_header_name = 'PAYMENT-SIGNATURE', payment_header_value = ${Buffer.from(JSON.stringify({ payload: { authorization: { validBefore: String(Math.floor(Date.now() / 1000) + 600) } } })).toString("base64")} WHERE id = ${c.approval_id}`);
        const both = await Promise.all([560, 0].map((sec) => getPaymentApproval(db as never, c.approval_id, c.retrieval_token, at(sec))));
        const handed = both.some((b) => b !== "missing" && b.payment_header !== null);
        const offered = both.some((b) => b !== "missing" && b.next_action.mcp_tool === "request_payment_approval");
        assert.ok(handed !== offered, JSON.stringify(both.map((b) => b !== "missing" && b.next_action.reason_code)));
      }
      // 渡した後の行（ヘッダは空）でも、効かなかったと答える。
      const c = await create(v2Answer(V2_ACCEPT));
      await db.execute(sql`UPDATE payment_approval_requests SET status = 'approved', payment_header_name = NULL, payment_header_value = NULL WHERE id = ${c.approval_id}`);
      assert.equal(await withholdPaymentHeader(db as never, c.approval_id), false);
    });

    await t.test("sign and wallet-check refuse another site's page and a page token that is not the newest", async () => {
      const created = await create(v2Answer(V2_ACCEPT));
      const token = (await issueApprovalActionToken(db as never, created.approval_id))!;
      const authorization = { from: PAY_TO, to: PAY_TO, value: AMOUNT, validAfter: "1", validBefore: "2", nonce: `0x${"ab".repeat(32)}` };
      for (const name of ["sign", "wallet-check"] as const) {
        const route = name === "sign" ? await import("../src/app/api/approve/[id]/sign/route") : await import("../src/app/api/approve/[id]/wallet-check/route");
        const post = async (origin: string, action_token: string) => {
          const body = JSON.stringify({ signature: `0x${"11".repeat(65)}`, authorization, address: PAY_TO, action_token });
          const request = new NextRequest(`https://vet402.com/api/approve/${created.approval_id}/${name}`, { method: "POST", headers: { origin, "content-type": "application/json" }, body });
          return (await route.POST(request, { params: Promise.resolve({ id: created.approval_id }) })).status;
        };
        assert.equal(await post("https://evil.example", token), 403, `${name} origin`);
        assert.equal(await post("https://vet402.com", "b".repeat(32)), 403, `${name} token`);
        assert.notEqual(await post("https://vet402.com", token), 403, `${name} control`);
      }
      assert.equal((await getApprovalById(db as never, created.approval_id))?.status, "pending");
    });

    const KNOWN = `0xef0100${KNOWN_DELEGATES[0]!.address.slice(2).toLowerCase()}`;
    const UNKNOWN = `0xef0100${"22".repeat(20)}`;
    // 回数の枠も試験ごとに消す（同じ試験の IP から1分に何度も押すため）。
    const reset = async () => {
      Object.assign(chain, { code: "0x", usdc: "ok", onUsdc: () => {} });
      await db.execute(sql`TRUNCATE ip_rate_limits`);
    };
    await reset();
    const stored = async (id: string) => (await getApprovalById(db as never, id))!;

    await t.test("MetaMask smart account: it approves, USDC is asked once, and the standard seller accepts the header", async () => {
      chain.code = KNOWN;
      usdcAsked.length = 0;
      const created = await create(v2Answer(V2_ACCEPT));
      const { w, page } = await approveWith(created.approval_id);
      assert.equal(page.alertText(), null);
      assert.match(page.text(), /Approved\..*MetaMask smart account.*a seller can have its own rule/);
      await page.close();
      assert.equal(usdcAsked.length, 1);
      const got = await getPaymentApproval(db as never, created.approval_id, created.retrieval_token);
      assert.ok(got !== "missing" && got.payment_header);
      const payload = JSON.parse(Buffer.from(got.payment_header.value, "base64").toString("utf8"));
      // USDC に聞いた署名と、渡した署名が同じ物。
      assert.ok(usdcAsked[0]!.includes(payload.payload.signature.slice(2, 130)));
      // 標準の facilitator は、コードのある財布を isValidSignature に聞く。委任先と同じ規則（持ち主の鍵だけ）で答える代役。
      const asked: string[] = [];
      const signer = {
        ...(facilitatorSigner as object),
        getCode: async () => KNOWN,
        readContract: async (c: { address: string; functionName: string; args: [`0x${string}`, `0x${string}`] }) => {
          asked.push(c.functionName);
          if (c.functionName !== "isValidSignature") return 0n; // 送金の模擬。本物の USDC では scripts/check-approval-on-base.ts が見る。
          const by = await recoverAddress({ hash: c.args[0], signature: c.args[1] });
          return by === getAddress(c.address) ? "0x1626ba7e" : "0xffffffff";
        },
      } as never;
      const verified = await new ExactEvmScheme(signer).verify(payload, V2_ACCEPT as never);
      assert.equal(verified.isValid, true, JSON.stringify(verified));
      assert.deepEqual(asked, ["isValidSignature", "transferWithAuthorization"]);
      assert.equal(verified.payer?.toLowerCase(), w.addresses[0]);
      await reset();
    });

    await t.test("a delegation outside the list is stopped before the signature window", async () => {
      chain.code = UNKNOWN;
      const created = await create(v2Answer(V2_ACCEPT));
      const { w, page } = await openFor(created.approval_id, { connected: true });
      await page.until(() => page.alertText() !== null, "alert");
      assert.match(page.alertText()!, /not on vet402's list/);
      assert.equal(page.button("Approve payment")!.disabled, true);
      assert.deepEqual(w.windows, []);
      await page.close();
      await reset();
    });

    for (const [name, during, code, say] of [
      ["to one outside the list while the wallet window is open", "window", UNKNOWN, /not on vet402's list/],
      ["to one outside the list while USDC is asked", "usdc", UNKNOWN, /not on vet402's list/],
      ["into something unreadable while USDC is asked", "usdc", "nope", /could not read this account/],
    ] as const) {
      await t.test(`the delegation changes ${name}: no header, and the request stays open`, async () => {
        chain.code = KNOWN;
        const change = () => void (chain.code = code);
        if (during === "usdc") chain.onUsdc = change;
        const created = await create(v2Answer(V2_ACCEPT));
        const { page } = await approveWith(created.approval_id, during === "window" ? { whileSigning: change } : {});
        assert.match(page.alertText()!, say);
        assert.ok(page.button("Check again"));
        assert.equal(page.button("Approve payment")!.disabled, true);
        await page.close();
        const row = await stored(created.approval_id);
        assert.deepEqual([row.status, row.paymentHeaderValue], ["pending", null]);
        await reset();
      });
    }

    for (const [usdc, say, retry] of [
      ["invalid", /USDC would refuse it.*Use another account/, "Check again"],
      ["short", /enough USDC on Base/, "Check again"],
      ["down", /could not ask USDC.*Press Approve payment again/, "Approve payment"],
      ["null", /could not ask USDC.*Press Approve payment again/, "Approve payment"],
    ] as const) {
      await t.test(`MetaMask smart account, USDC answers "${usdc}": no header, a next step, and the same request can still be approved`, async () => {
        chain.code = KNOWN;
        chain.usdc = usdc;
        const created = await create(v2Answer(V2_ACCEPT));
        const { page } = await approveWith(created.approval_id);
        assert.match(page.alertText()!, say);
        assert.match(page.text(), /^Status: pending/);
        const row = await stored(created.approval_id);
        assert.deepEqual([row.status, row.paymentHeaderValue], ["pending", null]);
        chain.usdc = "ok";
        assert.equal(page.button(retry)!.disabled, false);
        if (retry === "Check again") await page.press(retry);
        await page.until(() => page.button("Approve payment")?.disabled === false, "Approve enabled");
        await page.press("Approve payment");
        await page.until(() => page.text().includes("Approved."), "approved");
        await page.close();
        await reset();
      });
    }

    await t.test("a MetaMask smart account still needs the signature of its own key, and a plain account is not asked about", async () => {
      chain.code = KNOWN;
      usdcAsked.length = 0;
      const { handleApprovalSign } = await import("../src/lib/approve/handle-sign");
      const { buildApprovalTypedData } = await import("../src/lib/approve/typed-data");
      const { privateKeyToAccount } = await import("viem/accounts");
      const created = await create(v2Answer(V2_ACCEPT));
      const action_token = (await issueApprovalActionToken(db as never, created.approval_id))!;
      const row = await stored(created.approval_id);
      const owner = privateKeyToAccount(generatePrivateKey());
      const data = buildApprovalTypedData({ from: owner.address, payTo: row.payTo, amount: row.amount, nonce: row.eip3009Nonce!, serverTimeSec: Math.floor(Date.now() / 1000) });
      const signature = await privateKeyToAccount(generatePrivateKey()).sign({ hash: hashTypedData(data as never) });
      // 委任先が何でも認めると答えても、持ち主の鍵の署名でなければ受けない。USDC に聞くところまで行かない。
      const deps = { readWalletCode: async () => KNOWN, readUsdcAnswer: async () => "accepted" as const };
      assert.equal((await handleApprovalSign(db as never, created.approval_id, { signature, authorization: data.message, action_token }, deps)).code, "signature_mismatch");
      // 聞く口を渡し忘れたら通さない。
      const good = await owner.sign({ hash: hashTypedData(data as never) });
      const missing = await handleApprovalSign(db as never, created.approval_id, { signature: good, authorization: data.message, action_token }, { readWalletCode: deps.readWalletCode });
      assert.deepEqual(missing, { status: 503, code: "signature_check_unavailable" });
      await reset();
      const plain = await create(v2Answer(V2_ACCEPT));
      await (await approveWith(plain.approval_id)).page.close();
      assert.equal((await stored(plain.approval_id)).status, "approved");
      assert.deepEqual(usdcAsked, []);
    });
  });

}
