// 承認払いの Celo（2026-12-30）。旗・網の表・照合・署名の検証・読み手・案内・用件からの探し。
// DB と route と頁を通す試験は approve-celo.pg.test.ts。番号（L8 など）は設計の試験の表の行。
// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/approve-celo.test.ts
import { after, afterEach, before, beforeEach, test } from "node:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { hashTypedData } from "viem";
import { BASE_USDC, CELO_USDC } from "../src/lib/observatory/x402-payer";
import { requestPaymentApproval, type RequestApprovalIo, type RequestPaymentApprovalInput } from "../src/lib/approve/request";
import { requestApprovalFromQuery } from "../src/lib/approve/from-query";
import { APPROVAL_BASE, APPROVAL_CELO, approvalChainFor } from "../src/lib/approve/networks";
import { buildApprovalTypedData } from "../src/lib/approve/typed-data";
import { verifyApprovalSignature } from "../src/lib/approve/verify-signature";
import { approvalChainClient, readApprovalUsdcBalance } from "../src/lib/approve/chain-client";
import { APPROVAL_EXPIRY_MARGIN_SEC, APPROVAL_LATEST_VALID_BEFORE_SEC, readApprovalAuthorization } from "../src/lib/approve/authorization-use";
import { checkApprovalWallet, readApprovalWalletCode } from "../src/lib/approve/wallet-code";
import { KNOWN_DELEGATES, isKnownDelegate } from "../src/lib/approve/known-delegates";
import { approvalSignDeps } from "../src/lib/approve/sign-deps";
import { readUsdcAnswer } from "../src/lib/approve/usdc-accepts";
import { nextAfterGetApproval, type ApprovalSituation } from "../src/lib/approve/next-action";
import { getPaymentApproval } from "../src/lib/approve/get";
import { newEip3009Nonce, newRetrievalToken } from "../src/lib/approve/secrets";
import type { ApprovalRow } from "../src/lib/approve/store";
import { APPROVE_TEXT, approveServerText, approveSwitchText, approveText } from "../src/lib/approve/page-text";
import { checkAfterPaymentInput, requestPaymentApprovalInput, type FindSellersOutput } from "../src/lib/mcp/schemas";
import { parseAfterPayMcpArgs } from "../src/lib/after-pay/handle";
import { CELO_ADD_CHAIN_PARAMS, ethEnsureChain } from "../src/lib/wallet/eip1193";
import { REQUEST_APPROVAL_DESCRIPTION_WITH_CELO, TOOL_TEXT } from "../src/lib/mcp/text";
import { metamaskLikeWallet, type MetaMaskLikeOptions } from "./helpers/metamask-wallet";
import { openApprovePage } from "./helpers/approve-page";

const CELO = "eip155:42220";
const BASE = "eip155:8453";
const USDT_CELO = "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e";
const PAY_TO = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";
const URL_ = "https://api.example.org/weather";
const BANNED = [/\b(we|our|us)\b/i, /;/, /[\u2013\u2014]| - /, /,\s*not\b/i, /\bVet402\b/];

const saved = { flag: process.env.APPROVAL_CELO_ENABLED, rpc: process.env.CELO_RPC_URL };
const setEnv = (key: string, value: string | undefined) => void (value === undefined ? delete process.env[key] : (process.env[key] = value));
/** chainId だけ替えられる偽の RPC。コードは無し（EOA）と答え、eth_call の宛先を控える。 */
const node = { chainId: 42220, asked: [] as string[], callTo: [] as string[] };
const rpc = createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const one = (m: { id: number; method: string; params?: { to?: string }[] }) => {
      node.asked.push(m.method);
      if (m.method === "eth_call") node.callTo.push(String(m.params?.[0]?.to));
      return { jsonrpc: "2.0", id: m.id, result: m.method === "eth_chainId" ? `0x${node.chainId.toString(16)}` : "0x" };
    };
    const body = JSON.parse(raw);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(Array.isArray(body) ? body.map(one) : one(body)));
  });
});
before(() => new Promise<void>((r) => rpc.listen(0, "127.0.0.1", r)));
after(() => void rpc.close());
beforeEach(() => {
  Object.assign(node, { chainId: 42220, asked: [], callTo: [] });
  setEnv("APPROVAL_CELO_ENABLED", "true");
  setEnv("CELO_RPC_URL", `http://127.0.0.1:${(rpc.address() as AddressInfo).port}`);
});
afterEach(() => {
  setEnv("APPROVAL_CELO_ENABLED", saved.flag);
  setEnv("CELO_RPC_URL", saved.rpc);
});

const celoAccept = (over: Record<string, unknown> = {}) => ({ scheme: "exact", network: CELO, amount: "10000", asset: CELO_USDC, payTo: PAY_TO, maxTimeoutSeconds: 60, extra: { name: "USDC", version: "2" }, ...over });
const baseAccept = (over: Record<string, unknown> = {}) => ({ ...celoAccept(), network: BASE, asset: BASE_USDC, extra: { name: "USD Coin", version: "2" }, ...over });
const celoTerms = (over: Record<string, unknown> = {}) => ({ pay_to: PAY_TO, asset: CELO_USDC, amount: "10000", decimals: 6, network: CELO, scheme: "exact", ...over });

async function ask(input: Partial<RequestPaymentApprovalInput>, accepts: Record<string, unknown>[], seller: Record<string, unknown> = {}) {
  const seen = { live: 0, inserted: [] as Record<string, unknown>[], checked: [] as Record<string, unknown>[] };
  const io = {
    readLive: async () => {
      seen.live += 1;
      return { ok: true, body: { http_status: 402, checks: [] }, payableAccepts: accepts.map((a) => ({ x402Version: 2, asWritten: a, ...a })) };
    },
    insert: async (_db: unknown, row: Record<string, unknown>) => void seen.inserted.push(row),
  } as unknown as RequestApprovalIo;
  const check = async (_deps: unknown, i: Record<string, unknown>) => {
    seen.checked.push(i);
    return { not_in_catalog: false, recommendation: "ALLOW", verified_terms: celoTerms(), verified_pay_to_by_network: [{ network: CELO, pay_to: PAY_TO }], as_of: null, ...seller };
  };
  const out = await requestPaymentApproval({} as never, {} as never, { url: URL_, network: "celo", ...input }, check as never, io);
  return { out, seen, codes: out.ok ? [] : out.codes };
}

// ------------------------------------------------------------
// 旗と、開く時の照合
// ------------------------------------------------------------

test("flag off (unset or any value but true): Celo is refused with today's words before anything is read", async () => {
  for (const value of [undefined, "", "false", "1", "TRUE", "on"]) {
    setEnv("APPROVAL_CELO_ENABLED", value);
    for (const network of ["celo", CELO]) {
      const { out, seen } = await ask({ network }, [celoAccept(), baseAccept()]);
      assert.deepEqual(out, { ok: false, refused: true, reason: "Payment approval is supported only on Base (eip155:8453) USDC EIP-3009.", codes: ["unsupported_network"] }, String(value));
      assert.deepEqual([seen.live, seen.checked.length, seen.inserted.length], [0, 0, 0]);
      let finds = 0;
      const q = await requestApprovalFromQuery({ query: "weather", network }, { find: async () => (finds++, "x"), request: async () => assert.fail("not asked") });
      assert.deepEqual([q.ok ? null : q.codes, finds], [["unsupported_network"], 0]);
    }
  }
});

test("flag on: a Celo 402 opens a Celo row, and the seller is judged on Celo", async () => {
  for (const network of ["celo", CELO]) {
    const { out, seen } = await ask({ network }, [baseAccept({ payTo: OTHER }), celoAccept()]);
    assert.ok(out.ok, JSON.stringify(out));
    assert.equal(seen.checked[0]!.network, CELO);
    const row = seen.inserted[0]!;
    assert.deepEqual([row.network, row.asset, row.amount, row.payTo], [CELO, CELO_USDC, "10000", PAY_TO]);
    assert.deepEqual(row.accepted, celoAccept());
  }
});

test("flag on: leaving network out still opens Base, also when the seller takes Celo first", async () => {
  const terms = { verified_terms: { ...celoTerms(), network: BASE, asset: BASE_USDC }, verified_pay_to_by_network: [{ network: BASE, pay_to: PAY_TO }] };
  const { out, seen } = await ask({ network: undefined }, [celoAccept(), baseAccept()], terms);
  assert.ok(out.ok);
  assert.equal(seen.inserted[0]!.network, BASE);
  assert.equal("network" in seen.checked[0]!, false);
});

test("flag on: another chain is refused, and the reason names the two chains", async () => {
  const { out } = await ask({ network: "eip155:42161" }, [celoAccept()]);
  assert.ok(!out.ok && out.codes[0] === "unsupported_network" && /Base \(eip155:8453\) or Celo \(eip155:42220\)/.test(out.reason));
});

test("L8 L9 L10 L11: a Celo accept with another recipient, price, token or signing domain opens nothing", async () => {
  const onBase = { verified_terms: { ...celoTerms(), network: BASE, asset: BASE_USDC, pay_to: OTHER }, verified_pay_to_by_network: [{ network: BASE, pay_to: OTHER }] };
  const rows: [string, Record<string, unknown>[], Record<string, unknown>, Partial<RequestPaymentApprovalInput>, string][] = [
    ["recipient is not the verified one", [celoAccept({ payTo: OTHER })], {}, {}, "payee_mismatch"],
    ["recipient is verified on Base alone", [celoAccept({ payTo: OTHER })], onBase, {}, "payee_unverified_on_rail"],
    ["price above the verified one", [celoAccept({ amount: "10001" })], {}, {}, "price_above_declared"],
    ["price above max_amount_usd", [celoAccept()], {}, { max_amount_usd: 0.009999 }, "amount_above_agent_cap"],
    ["price above the user's cap", [celoAccept()], {}, { user_cap: { kind: "cap", atomic: 9_999n } }, "amount_above_user_cap"],
    ["price above 5 USDC", [celoAccept({ amount: "5000001" })], { verified_terms: celoTerms({ amount: "9000000" }) }, {}, "amount_above_cap"],
    ["USDT on Celo", [celoAccept({ asset: USDT_CELO })], {}, {}, "no_celo_accept"],
    ["Base's USDC address on Celo", [celoAccept({ asset: BASE_USDC })], {}, {}, "no_celo_accept"],
    ["Base's token name", [celoAccept({ extra: { name: "USD Coin", version: "2" } })], {}, {}, "no_celo_accept"],
    ["another version", [celoAccept({ extra: { name: "USDC", version: "1" } })], {}, {}, "no_celo_accept"],
    ["another scheme", [celoAccept({ scheme: "upto" })], {}, {}, "no_celo_accept"],
    ["x402 v1", [celoAccept({ x402Version: 1 })], {}, {}, "no_celo_accept"],
    ["the network written as celo", [celoAccept({ network: "celo" })], {}, {}, "no_celo_accept"],
    ["the seller takes Base alone", [baseAccept()], {}, {}, "no_celo_accept"],
    ["WARN", [celoAccept()], { recommendation: "WARN" }, {}, "recommendation_not_allow"],
    ["no Celo listing", [celoAccept()], { recommendation: null, network_unmatched: true }, {}, "recommendation_not_allow"],
  ];
  for (const [name, accepts, seller, input, code] of rows) {
    const { codes, seen } = await ask(input, accepts, seller);
    assert.deepEqual(codes, [code], name);
    assert.equal(seen.inserted.length, 0, name);
  }
});

// ------------------------------------------------------------
// CELO_RPC_URL
// ------------------------------------------------------------

test("without CELO_RPC_URL every Celo read throws, no request leaves, and no approval is opened", async () => {
  const realFetch = globalThis.fetch;
  const sent: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    sent.push(String(input));
    return Response.json({ jsonrpc: "2.0", id: 1, result: "0x" });
  }) as typeof fetch;
  try {
    for (const value of [undefined, "", "   "]) {
      setEnv("CELO_RPC_URL", value);
      const auth = { from: PAY_TO, to: OTHER, value: "1", validAfter: "0", validBefore: "1", nonce: newEip3009Nonce() };
      assert.throws(() => approvalChainClient(APPROVAL_CELO), /celo_rpc_unset/);
      await assert.rejects(async () => readApprovalWalletCode(PAY_TO, APPROVAL_CELO), /celo_rpc_unset/);
      await assert.rejects(async () => readApprovalUsdcBalance(PAY_TO, APPROVAL_CELO), /celo_rpc_unset/);
      await assert.rejects(async () => readApprovalAuthorization({ payer: PAY_TO, nonce: newEip3009Nonce(), chain: APPROVAL_CELO }), /celo_rpc_unset/);
      await assert.rejects(async () => readUsdcAnswer(auth as never, `0x${"11".repeat(64)}1b`, { chain: APPROVAL_CELO }), /celo_rpc_unset/);
      await assert.rejects(ask({}, [celoAccept()]), /celo_rpc_unset/);
      // 財布の確認は、読めない＝止める。
      assert.equal(((await checkApprovalWallet(PAY_TO, readApprovalWalletCode, APPROVAL_CELO)) as { code?: string }).code, "wallet_code_unreadable");
    }
    assert.deepEqual(sent, []);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("a CELO_RPC_URL that answers another chain id opens nothing, and no wallet code is read as Celo's", async () => {
  for (const chainId of [8453, 1]) {
    node.chainId = chainId;
    await assert.rejects(ask({}, [celoAccept()]), /celo_rpc_wrong_chain/);
    await assert.rejects(async () => readApprovalWalletCode(PAY_TO, APPROVAL_CELO), /celo_rpc_wrong_chain/);
    assert.equal(((await checkApprovalWallet(PAY_TO, readApprovalWalletCode, APPROVAL_CELO)) as { code?: string }).code, "wallet_code_unreadable");
  }
  assert.equal(node.asked.includes("eth_getCode"), false);
  node.chainId = 42220;
  assert.deepEqual(await checkApprovalWallet(PAY_TO, readApprovalWalletCode, APPROVAL_CELO), { ok: true, delegated: false });
  assert.ok((await ask({}, [celoAccept()])).out.ok);
});

test("the sign route's own readers ask the chain of the row, so a Celo delegate added later is asked about on Celo", async () => {
  const auth = { from: PAY_TO, to: OTHER, value: "1", validAfter: "0", validBefore: "1", nonce: newEip3009Nonce() };
  await approvalSignDeps.readUsdcAnswer(auth as never, `0x${"11".repeat(64)}1b`, APPROVAL_CELO);
  assert.deepEqual(node.callTo, [CELO_USDC]);
  await approvalSignDeps.readWalletCode(PAY_TO, APPROVAL_CELO);
  assert.ok(node.asked.includes("eth_getCode"));
  const route = readFileSync("src/app/api/approve/[id]/sign/route.ts", "utf8");
  assert.match(route, /handleApprovalSign\(db, id, body, approvalSignDeps\)/);
});

test("a chain outside the table has no reader and is not read as Base", () => {
  assert.equal(approvalChainFor("eip155:1"), null);
  assert.equal(approvalChainFor("celo"), null);
  assert.throws(() => approvalChainClient({ ...APPROVAL_CELO, caip2: "eip155:1" }), /approval_chain_without_reader/);
});

// ------------------------------------------------------------
// 署名の検証（L14・L15）
// ------------------------------------------------------------

test("L14 L15: a signature verifies on the chain of its own row and on no other", async () => {
  const owner = privateKeyToAccount(generatePrivateKey());
  const now = Math.floor(Date.now() / 1000);
  const nonce = newEip3009Nonce();
  const terms: Record<string, { network: string; asset: string; amount: string; payTo: string }> = { [CELO]: { network: CELO, asset: CELO_USDC, amount: "10000", payTo: PAY_TO }, [BASE]: { network: BASE, asset: BASE_USDC, amount: "10000", payTo: PAY_TO } };
  for (const chain of [APPROVAL_CELO, APPROVAL_BASE]) {
    const data = buildApprovalTypedData({ from: owner.address, payTo: PAY_TO, amount: "10000", nonce, serverTimeSec: now, chain });
    const payload = { signature: await owner.sign({ hash: hashTypedData(data as never) }), authorization: data.message as never };
    for (const [network, t] of Object.entries(terms)) {
      assert.equal(await verifyApprovalSignature(t, payload, now), network === chain.caip2, `${chain.label} signature on a ${network} row`);
    }
    assert.equal(await verifyApprovalSignature({ ...terms[chain.caip2]!, asset: USDT_CELO }, payload, now), false, "another token");
    assert.equal(await verifyApprovalSignature({ ...terms[chain.caip2]!, amount: "9999" }, payload, now), false, "another amount");
    assert.equal(await verifyApprovalSignature({ ...terms[chain.caip2]!, payTo: OTHER }, payload, now), false, "another recipient");
    assert.equal(await verifyApprovalSignature(terms[chain.caip2]!, payload, now + 481), false, "too little time left");
  }
  const { domain } = buildApprovalTypedData({ from: owner.address, payTo: PAY_TO, amount: "1", nonce, serverTimeSec: now, chain: APPROVAL_CELO });
  assert.deepEqual(domain, { name: "USDC", version: "2", chainId: 42220, verifyingContract: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C" });
});

// ------------------------------------------------------------
// 使用済みの読み（L13・L16）
// ------------------------------------------------------------

test("the authorization is read on the USDC contract of the row's own chain, at one block, and a wrong RPC is no answer", async () => {
  const asked: Record<string, unknown>[] = [];
  const client = (chainId: number, state: unknown, number: bigint | null = 77n) =>
    ({
      getChainId: async () => chainId,
      getBlock: async () => ({ number, timestamp: 1_800_000_000n }),
      readContract: async (args: Record<string, unknown>) => {
        asked.push(args);
        return state;
      },
    }) as never;
  const input = { payer: PAY_TO as `0x${string}`, nonce: newEip3009Nonce(), chain: APPROVAL_CELO };
  assert.deepEqual(await readApprovalAuthorization(input, client(42220, true)), { used: true, blockTimestamp: 1_800_000_000 });
  assert.deepEqual([asked[0]!.address, asked[0]!.blockNumber, asked[0]!.args], [CELO_USDC, 77n, [PAY_TO, input.nonce]]);
  assert.equal(await readApprovalAuthorization(input, client(8453, false)), null);
  assert.equal(asked.length, 1, "nothing is asked of a node on another chain");
  await assert.rejects(readApprovalAuthorization(input, client(42220, "0x")));
  await assert.rejects(readApprovalAuthorization(input, client(42220, false, null)));
});

const TOKEN = newRetrievalToken();
const APPROVED_AT = new Date("2026-12-30T00:00:00.000Z");
const DEAD_SEC = APPROVED_AT.getTime() / 1000 + APPROVAL_LATEST_VALID_BEFORE_SEC + APPROVAL_EXPIRY_MARGIN_SEC;
const celoRow = (over: Partial<ApprovalRow> = {}) =>
  ({ id: "a1", status: "approved", listingUrl: URL_, method: "GET", network: CELO, asset: CELO_USDC, amount: "10000", payTo: PAY_TO, expiresAt: APPROVED_AT, approvedAt: APPROVED_AT, payerAddress: OTHER, paymentHeaderName: null, paymentHeaderValue: null, retrievalTokenSha256: TOKEN.sha256Hex, eip3009Nonce: `0x${"ab".repeat(32)}`, ...over }) as ApprovalRow;

async function getWith(row: ApprovalRow, readAuthorization: (i: { chain: { caip2: string } }) => Promise<{ used: boolean; blockTimestamp: number } | null>) {
  const out = await getPaymentApproval({} as never, row.id, TOKEN.token, {
    clearExpired: async () => undefined,
    getRow: async () => row,
    takeHeader: async () => ({ name: "PAYMENT-SIGNATURE", value: "x" }),
    withholdHeader: async () => true,
    recordUrl: async () => null,
    readAuthorization: readAuthorization as never,
  });
  assert.ok(out !== "missing");
  return out;
}

test("L13 L16: after the Celo header was handed out, a new approval is offered when Celo shows unused and expired, and in no other case", async () => {
  const chains: string[] = [];
  const read = (answer: { used: boolean; blockTimestamp: number } | null | Error) => async (i: { chain: { caip2: string } }) => {
    chains.push(i.chain.caip2);
    if (answer instanceof Error) throw answer;
    return answer;
  };
  const cases: [string, Parameters<typeof read>[0], string][] = [
    ["used", { used: true, blockTimestamp: DEAD_SEC + 9_999 }, "authorization_used"],
    ["unused, node behind the deadline", { used: false, blockTimestamp: DEAD_SEC - 1 }, "authorization_unused_live"],
    ["unreadable (null)", null, "authorization_unreadable"],
    ["unreadable (throws)", new Error("rpc down"), "authorization_unreadable"],
    ["unused and past the deadline", { used: false, blockTimestamp: DEAD_SEC }, "authorization_unused_expired"],
  ];
  for (const [name, answer, reason] of cases) {
    const { next_action, next_step } = await getWith(celoRow(), read(answer));
    assert.equal(next_action.reason_code, reason, name);
    assert.equal(next_action.mcp_tool === "request_payment_approval", reason === "authorization_unused_expired", name);
    assert.doesNotMatch(next_step, /\bBase\b/, name);
  }
  assert.deepEqual([...new Set(chains)], [CELO]);
  // 行の資産が、その網の USDC でなければ、読まずに止める。
  const odd = await getWith(celoRow({ asset: BASE_USDC }), async () => assert.fail("not read"));
  assert.equal(odd.next_action.reason_code, "authorization_record_incomplete");
  // 本番の読み手が CELO_RPC_URL の無さで投げた時も、読めない側。
  setEnv("CELO_RPC_URL", undefined);
  const real = await getWith(celoRow(), (i) => readApprovalAuthorization({ payer: OTHER, nonce: newEip3009Nonce(), chain: i.chain as never }));
  assert.equal(real.next_action.reason_code, "authorization_unreadable");
});

// ------------------------------------------------------------
// 案内（L32）
// ------------------------------------------------------------

test("L32: every follow-up of a Celo approval names Celo, and a Base one stays as it was", () => {
  const withNetwork: [ApprovalSituation, string][] = [
    [{ kind: "closed_unsigned", status: "expired" }, "request_payment_approval"],
    [{ kind: "closed_unsigned", status: "rejected" }, "request_payment_approval"],
    [{ kind: "header_withheld" }, "request_payment_approval"],
    [{ kind: "unused_expired" }, "request_payment_approval"],
    [{ kind: "header_returned" }, "check_after_payment"],
    [{ kind: "used" }, "check_after_payment"],
  ];
  for (const [situation, tool] of withNetwork) {
    const celo = nextAfterGetApproval(celoRow(), situation);
    assert.equal(celo.next_action.mcp_tool, tool);
    assert.equal(celo.next_action.mcp_args!.network, CELO, situation.kind);
    assert.doesNotMatch(celo.next_step, /\bBase\b/);
    const base = nextAfterGetApproval(celoRow({ network: BASE, asset: BASE_USDC }), situation);
    assert.equal("network" in base.next_action.mcp_args!, false);
    if (tool === "request_payment_approval") requestPaymentApprovalInput.strict().parse(celo.next_action.mcp_args);
    else {
      const payment_response = Buffer.from(JSON.stringify({ success: true, network: CELO, transaction: `0x${"cd".repeat(32)}` })).toString("base64");
      const parsed = parseAfterPayMcpArgs(checkAfterPaymentInput.strict().parse({ ...celo.next_action.mcp_args, payment_response }));
      assert.ok(parsed.ok && parsed.value.network === CELO);
    }
  }
});

// ------------------------------------------------------------
// 用件からの探し
// ------------------------------------------------------------

test("query on Celo: find gets the chain and pay_asset together, rows are read by pay_with, and the pick opens on Celo", async () => {
  const accept = (over: Record<string, unknown> = {}) => ({ accept: { network: CELO, asset: CELO_USDC.toLowerCase(), amount: "10000", pay_to: PAY_TO, scheme: "exact", ...over } });
  const sellers = [
    { url: "https://no-pay-with.example/w", network: CELO, price_usd: 0.01 },
    { url: "https://pays-base.example/w", network: CELO, price_usd: 0.01, pay_with: accept({ network: BASE, asset: BASE_USDC }) },
    { url: "https://celo-token-on-base.example/w", network: CELO, price_usd: 0.01, pay_with: accept({ network: BASE }) },
    { url: "https://usdt.example/w", network: CELO, price_usd: 0.01, pay_with: accept({ asset: USDT_CELO }) },
    { url: "https://pricey.example/w", network: CELO, price_usd: 0.01, pay_with: accept({ amount: "500001" }) },
    { url: "https://listed-on-base.example/w", network: BASE, price_usd: 9, pay_with: accept({ amount: "500000" }) },
  ];
  const finds: unknown[][] = [];
  const asked: RequestPaymentApprovalInput[] = [];
  const run = (network?: string) =>
    requestApprovalFromQuery(
      { query: "weather", network, max_amount_usd: 0.5 },
      {
        find: async (...args) => (finds.push(args), { sellers } as unknown as FindSellersOutput),
        request: async (input) => (asked.push(input), { ok: false, refused: true, reason: "no", codes: ["x"] }),
      },
    );
  const out = await run("celo");
  assert.deepEqual(finds, [["weather", { pay_network: CELO, pay_asset: "USDC" }]]);
  assert.deepEqual(asked.map((a) => [a.url, a.network, a.max_amount_usd]), [["https://listed-on-base.example/w", CELO, 0.5]]);
  assert.ok(!out.ok && /could open a Celo USDC approval/.test(out.reason));
  finds.length = asked.length = 0;
  await run();
  assert.deepEqual(finds, [["weather"]]);
  assert.ok(asked.every((a) => !("network" in a)));
});

test("MCP entry: query on Celo passes the production reading of pay_network and pay_asset, and asks for a Celo approval", async () => {
  const { createMcpHandler } = await import("mcp-handler");
  const { registerVet402Tools } = await import("../src/lib/mcp/tools");
  const { productionMcpDeps } = await import("../src/lib/mcp/deps");
  const { __setDbForTests } = await import("../src/lib/db/client");
  const id = "00000000-0000-4000-8000-0000000000a1";
  const listing = { observatoryId: id, resourceKey: URL_, url: URL_, description: "Hourly weather JSON.", priceAmount: "10000", network: BASE, delivered30d: 10, paidAttempts30d: 10, resultUnseen30d: 0, lastAttemptAt: "2026-12-01T00:00:00.000Z" };
  const asked: RequestPaymentApprovalInput[] = [];
  const paid: { network: string; asset: string }[] = [];
  const deps = {
    ...productionMcpDeps(),
    findAlternatives: (async () => ({ fetchedAt: "2026-12-01T00:00:00.000Z", listings: [listing] })) as never,
    findUntested: (async () => []) as never,
    checkFindRows: (async () => new Map([[id, { recommendation: "ALLOW" as const, reason_codes: [], checked_at: null }]])) as never,
    payWithRecords: (async (_ids: string[], pw: { network: string; asset: string }) => {
      paid.push(pw);
      return new Map([[id, { accept: { network: CELO, asset: CELO_USDC, amount: "10000", payTo: PAY_TO, scheme: "exact" }, paidAttemptsOnAsset30d: 1, deliveredOnAsset30d: 1, lastDeliveredOnAssetAt: null, lastDeliveredOnAssetTx: null, lastDeliveredOnAssetNetwork: null }]]);
    }) as never,
    requestApproval: (async (_db: unknown, _deps: unknown, input: RequestPaymentApprovalInput) => (asked.push(input), { ok: false, refused: true, reason: "stop here", codes: ["test"] })) as never,
  };
  const handler = createMcpHandler((server) => registerVet402Tools(server, deps, { unavailable: false }), { serverInfo: { name: "t", version: "1.0.0" } });
  const rpc = async (method: string, params: unknown) => {
    const res = await handler(new Request("http://localhost:3000/api/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }));
    const text = await res.text();
    const line = text.split("\n").find((l) => l.startsWith("data:"));
    return JSON.parse(line ? line.slice(5) : text).result;
  };
  __setDbForTests({});
  try {
    const result = await rpc("tools/call", { name: "request_payment_approval", arguments: { query: "weather", network: "celo" } });
    // 断りは isError。断りの中身が道具の答えであって、例外の文でない事を見る。
    assert.equal(result.isError, true, result.content?.[0]?.text);
    assert.deepEqual([result.structuredContent?.refused, result.structuredContent?.codes], [true, ["no_approvable_seller"]], result.content?.[0]?.text);
    assert.deepEqual(paid.map((p) => [p.network, p.asset]), [[CELO, CELO_USDC.toLowerCase()]], result.content?.[0]?.text);
    assert.deepEqual(asked.map((a) => [a.url, a.network]), [[URL_, CELO]], result.content?.[0]?.text);
    const describe = async () => {
      const list = await rpc("tools/list", {});
      return { chars: JSON.stringify(list).length, text: (list.tools as { name: string; description: string }[]).find((t) => t.name === "request_payment_approval")!.description };
    };
    const on = await describe();
    assert.equal(on.text, REQUEST_APPROVAL_DESCRIPTION_WITH_CELO);
    assert.ok(on.chars / 4 <= 5_000, String(on.chars / 4));
    setEnv("APPROVAL_CELO_ENABLED", undefined);
    assert.equal((await describe()).text, TOOL_TEXT.request_payment_approval.description);
  } finally {
    __setDbForTests(null);
  }
});

// ------------------------------------------------------------
// 財布のコード（L19）
// ------------------------------------------------------------

test("L19: on Celo a plain account passes, every delegation and contract stops, and the reason does not send people to MetaMask's contract", async () => {
  const known = `0xef0100${KNOWN_DELEGATES[0]!.address.slice(2)}`;
  assert.equal(isKnownDelegate(KNOWN_DELEGATES[0]!.address), true);
  assert.equal(isKnownDelegate(KNOWN_DELEGATES[0]!.address, APPROVAL_CELO), false);
  const seen: string[] = [];
  const on = (code: string | undefined) =>
    checkApprovalWallet(PAY_TO, async (_a, chain) => (seen.push(chain.caip2), code), APPROVAL_CELO);
  assert.deepEqual(await on(undefined), { ok: true, delegated: false });
  for (const [code, want] of [[known, "eip7702_delegated_wallet"], [`0xef0100${"22".repeat(20)}`, "eip7702_delegated_wallet"], ["0x6080", "contract_wallet"], ["zz", "wallet_code_unreadable"]] as const) {
    const out = await on(code);
    assert.ok(!out.ok && out.code === want, code);
    assert.doesNotMatch(out.reason, /MetaMask|\bBase\b/);
    for (const rule of BANNED) assert.doesNotMatch(out.reason, rule);
  }
  assert.deepEqual([...new Set(seen)], [CELO]);
});

test("the USDC question for a delegated account goes to Celo's USDC", async () => {
  const sent: { params: unknown[] }[] = [];
  const auth = { from: PAY_TO, to: OTHER, value: "1", validAfter: "0", validBefore: "1", nonce: newEip3009Nonce() };
  await readUsdcAnswer(auth as never, `0x${"11".repeat(64)}1b`, { chain: APPROVAL_CELO, request: async (a) => (sent.push(a), "0x") });
  assert.equal((sent[0]!.params[0] as { to: string }).to, CELO_USDC);
});

// ------------------------------------------------------------
// 頁と切り替え（L18）
// ------------------------------------------------------------

test("Celo's add-chain values are the ones the Celo lane measured", () => {
  assert.deepEqual(CELO_ADD_CHAIN_PARAMS, { chainId: "0xa4ec", chainName: "Celo", nativeCurrency: { name: "CELO", symbol: "CELO", decimals: 18 }, rpcUrls: ["https://forno.celo.org"], blockExplorerUrls: ["https://celoscan.io"] });
});

test("ethEnsureChain adds Celo to a wallet that does not know it, and adds no other unknown chain", async () => {
  const w = metamaskLikeWallet({ keys: [generatePrivateKey()] });
  assert.deepEqual(await ethEnsureChain(w.eth, 42220), { ok: true, chainId: 42220 });
  assert.deepEqual(w.windows, ["add_network"]);
  const other = metamaskLikeWallet({ keys: [generatePrivateKey()] });
  assert.equal((await ethEnsureChain(other.eth, 42161)).ok, false);
  assert.deepEqual(other.windows, []);
});

async function openCelo(wallet: Partial<MetaMaskLikeOptions>, props: { network?: string } = {}) {
  const w = metamaskLikeWallet({ keys: [generatePrivateKey()], connected: true, ...wallet });
  const signed: { signature: string; authorization: never }[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith("/wallet-check")) return Response.json({ ok: true, code: "eoa", funded: true, server_time: Math.floor(Date.now() / 1000) });
    signed.push(JSON.parse(String(init?.body)));
    return Response.json({ ok: true, code: "approved" });
  }) as typeof fetch;
  const now = Date.now();
  const page = await openApprovePage({ id: "a1", network: CELO, payTo: PAY_TO, amount: "10000", eip3009Nonce: newEip3009Nonce(), actionToken: "t".repeat(32), expiresAtMs: now + 900_000, serverNowMs: now, ...props }, w.eth);
  return { w, page, signed, done: async () => (await page.close(), void (globalThis.fetch = realFetch)) };
}

test("L18: from another chain the page asks the wallet to move, signs on Celo, and the signature is the Celo one", async () => {
  for (const known of [[1, 8453], [1, 42220]]) {
    const { w, page, signed, done } = await openCelo({ chain: 8453, known });
    try {
      assert.match(page.text(), /This page moves the wallet to Celo for you\./);
      await page.until(() => page.button("Approve payment")?.disabled === false, "ready");
      await page.press("Approve payment");
      await page.until(() => page.text().includes("Approved."), "approved");
      assert.deepEqual(w.windows, [known.includes(42220) ? "network" : "add_network", "signature"]);
      assert.equal(w.chain(), 42220);
      const now = Math.floor(Date.now() / 1000);
      assert.equal(await verifyApprovalSignature({ network: CELO, asset: CELO_USDC, amount: "10000", payTo: PAY_TO }, signed[0]!, now), true);
      assert.equal(await verifyApprovalSignature({ network: BASE, asset: BASE_USDC, amount: "10000", payTo: PAY_TO }, signed[0]!, now), false);
    } finally {
      await done();
    }
  }
});

test("L18: a switch that is declined, or answered without moving, asks for no signature and can be pressed again", async () => {
  let decline = true;
  const refused = await openCelo({ chain: 8453, known: [1, 8453], decline: (x) => x === "add_network" && decline });
  try {
    await refused.page.until(() => refused.page.button("Approve payment")?.disabled === false, "ready");
    await refused.page.press("Approve payment");
    await refused.page.until(() => refused.page.alertText() !== null, "alert");
    assert.equal(refused.page.alertText(), "The switch to Celo was declined, so nothing was signed. Press the button to ask the wallet again.");
    assert.deepEqual([refused.w.calls.includes("eth_signTypedData_v4"), refused.signed.length], [false, 0]);
    decline = false;
    await refused.page.press("Switch to Celo and approve");
    await refused.page.until(() => refused.page.text().includes("Approved."), "approved on the second press");
  } finally {
    await refused.done();
  }
  // 財布が「替えた」と言って、前の網のまま。
  const liar = await openCelo({ chain: 8453, known: [1, 8453, 42220], chainLag: 1_000 });
  try {
    await liar.page.until(() => liar.page.button("Approve payment")?.disabled === false, "ready");
    await liar.page.press("Approve payment");
    await liar.page.until(() => liar.page.alertText() !== null, "alert");
    assert.match(liar.page.alertText()!, /did not move to Celo, so nothing was signed/);
    assert.deepEqual([liar.w.calls.includes("eth_signTypedData_v4"), liar.signed.length], [false, 0]);
  } finally {
    await liar.done();
  }
});

test("a wallet that leaves Celo during the server's check is not asked to sign", async () => {
  const realFetch = globalThis.fetch;
  const w = metamaskLikeWallet({ keys: [generatePrivateKey()], connected: true, chain: 42220, known: [8453, 42220], permitted: [8453, 42220] });
  let checks = 0;
  globalThis.fetch = (async () => {
    if (++checks === 2) w.selectChain(8453);
    return Response.json({ ok: true, code: "eoa", funded: true, server_time: Math.floor(Date.now() / 1000) });
  }) as typeof fetch;
  const now = Date.now();
  const page = await openApprovePage({ id: "a1", network: CELO, payTo: PAY_TO, amount: "10000", eip3009Nonce: newEip3009Nonce(), actionToken: "t".repeat(32), expiresAtMs: now + 900_000, serverNowMs: now }, w.eth);
  try {
    await page.until(() => page.button("Approve payment")?.disabled === false, "ready");
    await page.press("Approve payment");
    await page.until(() => /did not move to Celo/.test(page.alertText() ?? ""), "stopped");
    assert.equal(w.calls.includes("eth_signTypedData_v4"), false);
  } finally {
    await page.close();
    globalThis.fetch = realFetch;
  }
});

test("a request on a chain outside the table shows no button that could sign", async () => {
  const { w, page, done } = await openCelo({}, { network: "eip155:1" });
  try {
    assert.equal(page.host.querySelectorAll("button").length, 0);
    assert.equal(w.calls.includes("eth_signTypedData_v4"), false);
  } finally {
    await done();
  }
});

test("the way out to Base is shown when the listing is on Base too, starts with Reject, and is absent otherwise", async () => {
  for (const code of ["eip7702_delegated_wallet", "insufficient_usdc"]) {
    assert.match(approveServerText(code, "Celo", true), /press Reject and ask the agent for an approval on Base\.$/, code);
    assert.doesNotMatch(approveServerText(code, "Celo", false), /\bBase\b/, code);
    assert.match(approveServerText(code, "Celo", false), /\bCelo\b.*another account\.$/, code);
    for (const rule of BANNED) assert.doesNotMatch(approveServerText(code, "Celo", true), rule);
    assert.equal(approveServerText(code, "Base", true), approveServerText(code), "Base keeps its sentence");
  }
  const realFetch = globalThis.fetch;
  for (const baseListed of [true, false]) {
    for (const answer of [{ ok: true, code: "eoa", funded: false, server_time: 1 }, { ok: false, code: "eip7702_delegated_wallet" }]) {
      globalThis.fetch = (async () => Response.json(answer, { status: answer.ok ? 200 : 422 })) as typeof fetch;
      const now = Date.now();
      const w = metamaskLikeWallet({ keys: [generatePrivateKey()], connected: true });
      const page = await openApprovePage({ id: "a1", network: CELO, baseListed, payTo: PAY_TO, amount: "10000", eip3009Nonce: newEip3009Nonce(), actionToken: "t".repeat(32), expiresAtMs: now + 900_000, serverNowMs: now }, w.eth);
      try {
        await page.until(() => page.alertText() !== null, "alert");
        assert.equal(/approval on Base/.test(page.alertText()!), baseListed, answer.code);
      } finally {
        await page.close();
        globalThis.fetch = realFetch;
      }
    }
  }
});

test("a purchase approved on the other chain: the page names that chain and offers no signature", async () => {
  for (const [on, other] of [["Celo", "Base"], ["Base", "Celo"]]) {
    const text = approveServerText("other_chain_approval_live", on);
    assert.equal(text, `You already approved this purchase on ${other}, so nothing from this page was passed to the agent. Go back to the agent. It checks whether that payment was used.`);
    for (const rule of BANNED) assert.doesNotMatch(text, rule);
  }
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({ ok: false, code: "other_chain_approval_live" }, { status: 409 })) as typeof fetch;
  const now = Date.now();
  const w = metamaskLikeWallet({ keys: [generatePrivateKey()], connected: true });
  const page = await openApprovePage({ id: "a1", network: CELO, payTo: PAY_TO, amount: "10000", eip3009Nonce: newEip3009Nonce(), actionToken: "t".repeat(32), expiresAtMs: now + 900_000, serverNowMs: now }, w.eth);
  try {
    await page.until(() => /already approved this purchase on Base/.test(page.alertText() ?? ""), "alert");
    assert.equal(page.button("Approve payment")!.disabled, true);
    assert.deepEqual(w.windows, []);
  } finally {
    await page.close();
    globalThis.fetch = realFetch;
  }
});

test("the other chain was approved while the wallet window was open: the page stops this account", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    String(input).endsWith("/wallet-check")
      ? Response.json({ ok: true, code: "eoa", funded: true, server_time: Math.floor(Date.now() / 1000) })
      : Response.json({ ok: false, code: "other_chain_approval_live" }, { status: 409 })) as typeof fetch;
  const now = Date.now();
  const w = metamaskLikeWallet({ keys: [generatePrivateKey()], connected: true, chain: 42220, known: [42220] });
  const page = await openApprovePage({ id: "a1", network: CELO, payTo: PAY_TO, amount: "10000", eip3009Nonce: newEip3009Nonce(), actionToken: "t".repeat(32), expiresAtMs: now + 900_000, serverNowMs: now }, w.eth);
  try {
    await page.until(() => page.button("Approve payment")?.disabled === false, "ready");
    await page.press("Approve payment");
    await page.until(() => /already approved this purchase on Base/.test(page.alertText() ?? ""), "alert");
    assert.equal(page.button("Approve payment")!.disabled, true);
  } finally {
    await page.close();
    globalThis.fetch = realFetch;
  }
});

test("the page's Celo sentences name Celo, never Base, and never send a person to change the network by hand", () => {
  const celo = [
    ...Object.values(approveText("Celo")),
    ...["eip7702_delegated_wallet", "contract_wallet", "insufficient_usdc", "signature_refused_by_usdc", "signature_check_unavailable", "wallet_code_unreadable", "signature_mismatch", "unavailable"].map((c) => approveServerText(c, "Celo")),
    ...(["refused", "pending", "failed"] as const).map((reason) => approveSwitchText({ ok: false, reason, chainId: 1 }, "Celo")),
    REQUEST_APPROVAL_DESCRIPTION_WITH_CELO,
  ];
  for (const line of celo) {
    if (line !== REQUEST_APPROVAL_DESCRIPTION_WITH_CELO) assert.doesNotMatch(line, /\bBase\b/);
    assert.doesNotMatch(line, /(switch|change|select|add) (the |your |a )?(network|chain)|to the Celo network|in (the |your )?wallet settings|manually/i);
    for (const rule of BANNED) assert.doesNotMatch(line, rule);
  }
  assert.equal(approveText("Base"), APPROVE_TEXT);
  assert.match(REQUEST_APPROVAL_DESCRIPTION_WITH_CELO, /on either chain until get_payment_approval returns next_action request_payment_approval\./);
});

test("the flag is read where a new approval opens and in the tool list, and nowhere an open row is handled", () => {
  const readers = ["get", "handle-sign", "handle-wallet-check", "handle-reject", "verify-signature", "authorization-use", "chain-client", "networks", "next-action", "store", "wallet-code", "usdc-accepts"].map((f) => `src/lib/approve/${f}.ts`);
  for (const file of [...readers, "src/app/approve/[id]/page.tsx", "src/app/approve/[id]/ApproveWallet.tsx", "src/app/api/approve/[id]/sign/route.ts", "src/app/api/approve/[id]/wallet-check/route.ts"]) {
    assert.doesNotMatch(readFileSync(file, "utf8"), /approvalCeloEnabled|APPROVAL_CELO_ENABLED/, file);
  }
});
