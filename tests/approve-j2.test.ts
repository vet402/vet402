// J2（2026-12-22）: 承認払いの #5 探す→承認リンクを1手 / #7 EIP-7702 の財布を署名の前に止める / #8 利用者が上限を下げる口。
// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/approve-j2.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { classifyWalletCode, checkApprovalWallet } from "@/lib/approve/wallet-code";
import { parseUserApprovalCap, userApprovalCapFromUrl, usdTextToAtomic, withinUserApprovalCap } from "@/lib/approve/user-cap";
import { requestPaymentApproval, type RequestApprovalIo, type RequestPaymentApprovalInput, type RequestPaymentApprovalResult } from "@/lib/approve/request";
import { nextAfterApprovalRequest } from "@/lib/approve/next-action";
import { requestApprovalFromQuery, FROM_QUERY_MAX_TRIES } from "@/lib/approve/from-query";
import type { CheckSellerOutput, FindSellersOutput } from "@/lib/mcp/schemas";
import type { CheckSellerDeps } from "@/lib/mcp/check-seller-deps";
import { BASE_USDC } from "@/lib/observatory/x402-payer";
import { TERMS_BASE_NETWORK } from "../packages/sdk/src/terms-match";

delete process.env.DATABASE_URL;
process.env.PROXY_HEADER_SOURCE = "generic";

const EOA = "0x1111111111111111111111111111111111111111";
const DELEGATED = `0xef0100${"ab".repeat(20)}`;

// ------------------------------------------------------------
// #7
// ------------------------------------------------------------

test("#7 classifyWalletCode: empty is EOA, 0xef0100 + 20 bytes is EIP-7702, other code is a contract", () => {
  assert.equal(classifyWalletCode(undefined), "eoa");
  assert.equal(classifyWalletCode("0x"), "eoa");
  assert.equal(classifyWalletCode(DELEGATED), "eip7702_delegated");
  assert.equal(classifyWalletCode(DELEGATED.toUpperCase().replace("0X", "0x")), "eip7702_delegated");
  assert.equal(classifyWalletCode("0x6080604052"), "contract");
  // 印だけで長さが違うものは 7702 と呼ばないが、コードはあるので止める側（contract）。
  assert.equal(classifyWalletCode("0xef0100ab"), "contract");
});

test("#7 checkApprovalWallet: delegated and contract wallets stop with a reason, EOA passes", async () => {
  assert.deepEqual(await checkApprovalWallet(EOA, async () => undefined), { ok: true, delegated: false });
  assert.deepEqual(await checkApprovalWallet(EOA, async () => "0x"), { ok: true, delegated: false });
  const d = await checkApprovalWallet(EOA, async () => DELEGATED);
  assert.equal(d.ok, false);
  assert.equal(!d.ok && d.code, "eip7702_delegated_wallet");
  assert.match(!d.ok ? d.reason : "", /EIP-7702/);
  const c = await checkApprovalWallet(EOA, async () => "0x6080604052");
  assert.equal(!c.ok && c.code, "contract_wallet");
});

test("#7 checkApprovalWallet: unreadable code stops (fail closed)", async () => {
  const thrown = await checkApprovalWallet(EOA, async () => {
    throw new Error("rpc timeout");
  });
  assert.equal(!thrown.ok && thrown.code, "wallet_code_unreadable");
  const garbage = await checkApprovalWallet(EOA, async () => "not-hex");
  assert.equal(!garbage.ok && garbage.code, "wallet_code_unreadable");
  // RPC の result: null は EOA ではなく読めなかった扱い（点検 低2）。
  const nullResult = await checkApprovalWallet(EOA, async () => null);
  assert.equal(!nullResult.ok && nullResult.code, "wallet_code_unreadable");
  const badAddr = await checkApprovalWallet("0x123", async () => undefined);
  assert.equal(!badAddr.ok && badAddr.code, "wallet_code_unreadable");
});

test("#7 the approve page asks wallet-check before eth_signTypedData_v4", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync("src/app/approve/[id]/ApproveWallet.tsx", "utf8");
  const check = src.indexOf("/wallet-check");
  const sign = src.indexOf('"eth_signTypedData_v4"');
  assert.ok(check > 0 && sign > 0, "both calls exist");
  assert.ok(check < sign, "wallet-check comes before the signature request");
});

// ------------------------------------------------------------
// #8
// ------------------------------------------------------------

test("#8 usdTextToAtomic reads decimals without floats", () => {
  assert.equal(usdTextToAtomic("1"), 1_000_000n);
  assert.equal(usdTextToAtomic("0.25"), 250_000n);
  assert.equal(usdTextToAtomic("0.000001"), 1n);
  assert.equal(usdTextToAtomic("0.0000001"), null);
  assert.equal(usdTextToAtomic("1e3"), null);
  assert.equal(usdTextToAtomic("-1"), null);
  assert.equal(usdTextToAtomic(""), null);
});

test("#8 parseUserApprovalCap only lowers: above 5 stays at 5, unreadable is invalid", () => {
  assert.deepEqual(parseUserApprovalCap([]), { kind: "none" });
  assert.deepEqual(parseUserApprovalCap(["1"]), { kind: "cap", atomic: 1_000_000n });
  assert.deepEqual(parseUserApprovalCap(["10"]), { kind: "cap", atomic: 5_000_000n });
  assert.deepEqual(parseUserApprovalCap(["999999999"]), { kind: "cap", atomic: 5_000_000n });
  for (const bad of ["0", "0.0", "abc", "-1", "1e3", "Infinity", "NaN", " "]) {
    assert.deepEqual(parseUserApprovalCap([bad]), { kind: "invalid" }, bad);
  }
  assert.deepEqual(parseUserApprovalCap(["1", "4"]), { kind: "invalid" });
});

test("#8 userApprovalCapFromUrl reads approval_max_usd from the connection URL", () => {
  assert.deepEqual(userApprovalCapFromUrl("https://vet402.com/mcp"), { kind: "none" });
  assert.deepEqual(userApprovalCapFromUrl("https://vet402.com/mcp?approval_max_usd=0.5"), { kind: "cap", atomic: 500_000n });
  assert.deepEqual(userApprovalCapFromUrl("https://vet402.com/mcp?approval_max_usd=x"), { kind: "invalid" });
  // 綴りの違う鍵は無視せず invalid（点検 低1）。
  assert.deepEqual(userApprovalCapFromUrl("https://vet402.com/mcp?APPROVAL_MAX_USD=1"), { kind: "invalid" });
  assert.deepEqual(userApprovalCapFromUrl("https://vet402.com/mcp?Approval_Max_Usd=1"), { kind: "invalid" });
  assert.deepEqual(
    userApprovalCapFromUrl("https://vet402.com/mcp?approval_max_usd=1&APPROVAL_MAX_USD=4"),
    { kind: "invalid" },
  );
  assert.deepEqual(userApprovalCapFromUrl("https://vet402.com/mcp?other=1"), { kind: "none" });
  assert.equal(withinUserApprovalCap("500000", { kind: "cap", atomic: 500_000n }), true);
  assert.equal(withinUserApprovalCap("500001", { kind: "cap", atomic: 500_000n }), false);
  assert.equal(withinUserApprovalCap("1", { kind: "invalid" }), false);
  assert.equal(withinUserApprovalCap("5000000", { kind: "none" }), true);
});

const SELLER_ALLOW = {
  canonical_url: "https://api.example.org/x",
  method: "GET",
  not_in_catalog: false,
  recommendation: "ALLOW",
  verified_terms: {
    purchase_id: "p1",
    pay_to: EOA,
    asset: BASE_USDC,
    amount: "10000",
    decimals: 6,
    network: TERMS_BASE_NETWORK,
    scheme: "exact",
    protocol: "x402",
    verified_at: "2026-01-01T00:00:00.000Z",
  },
  verified_pay_to_by_network: [
    { network: TERMS_BASE_NETWORK, pay_to: EOA, purchase_id: "p1", verified_at: "2026-01-01T00:00:00.000Z" },
  ],
  as_of: "2026-01-01T00:00:00.000Z",
} as unknown as CheckSellerOutput;

function fakeIo() {
  const calls = { live: 0, insert: 0, inserted: [] as Record<string, unknown>[] };
  const io = {
    readLive: (async () => {
      calls.live += 1;
      return {
        ok: true,
        body: { http_status: 402 },
        payableAccepts: [{ scheme: "exact", network: TERMS_BASE_NETWORK, amount: "10000", asset: BASE_USDC, payTo: EOA }],
      };
    }) as unknown as RequestApprovalIo["readLive"],
    insert: (async (_db: unknown, row: Record<string, unknown>) => {
      calls.insert += 1;
      calls.inserted.push(row);
      return "id";
    }) as never,
  };
  return { io, calls };
}

const NO_DEPS = {} as CheckSellerDeps;
const FAKE_DB = {} as never;
const runCheck = (async () => SELLER_ALLOW) as never;

test("#8 requestPaymentApproval: amount above the user cap opens no approval", async () => {
  const { io, calls } = fakeIo();
  const out = await requestPaymentApproval(
    FAKE_DB,
    NO_DEPS,
    { url: "https://api.example.org/x", user_cap: { kind: "cap", atomic: 9_999n } },
    runCheck,
    io,
  );
  assert.equal(out.ok, false);
  assert.deepEqual(!out.ok && out.codes, ["amount_above_user_cap"]);
  assert.equal(calls.insert, 0);
});

test("#8 requestPaymentApproval: amount at the user cap opens the approval with unchanged payTo and amount", async () => {
  const { io, calls } = fakeIo();
  const out = await requestPaymentApproval(
    FAKE_DB,
    NO_DEPS,
    { url: "https://api.example.org/x", user_cap: { kind: "cap", atomic: 10_000n } },
    runCheck,
    io,
  );
  assert.equal(out.ok, true);
  assert.equal(calls.insert, 1);
  assert.equal(calls.inserted[0]!.amount, "10000");
  assert.equal(calls.inserted[0]!.payTo, EOA);
});

test("#8 requestPaymentApproval: an unreadable user cap refuses before reading the live 402", async () => {
  const { io, calls } = fakeIo();
  const out = await requestPaymentApproval(FAKE_DB, NO_DEPS, { url: "https://api.example.org/x", user_cap: { kind: "invalid" } }, runCheck, io);
  assert.deepEqual(!out.ok && out.codes, ["invalid_user_approval_cap"]);
  assert.equal(calls.live, 0);
  assert.equal(calls.insert, 0);
});

// ------------------------------------------------------------
// #5
// ------------------------------------------------------------

function findOut(sellers: { url: string; network: string | null; price_usd: number | null }[]): FindSellersOutput {
  return {
    query: "weather",
    sellers: sellers.map((s) => ({
      ...s,
      delivered_30d: 10,
      paid_attempts_30d: 10,
      result_unseen_30d: 0,
      delivered_rate_pct: 100,
      wilson_lower_bound: 0.7,
      last_attempt_at: null,
      record_url: "https://vet402.com/r/x",
    })),
    untested: [],
    method_url: "https://vet402.com/how-verdicts-work",
    rate_formula: "t",
    rules_version: "t",
    as_of: "2026-12-22T00:00:00.000Z",
    truncated: false,
  } as unknown as FindSellersOutput;
}

const OK_APPROVAL = (url: string): RequestPaymentApprovalResult => ({
  ok: true,
  approval_id: `id-${url.length}`,
  approval_url: "https://vet402.com/approve/x",
  expires_at: "2026-12-22T00:15:00.000Z",
  poll: { tool: "get_payment_approval", id: "x" },
  retrieval_token: "t",
  status: "pending",
  ...nextAfterApprovalRequest({ id: "x", retrievalToken: "t" }),
});

test("#5 query: skips non-Base and over-cap rows, returns the first approval with the chosen url", async () => {
  const asked: RequestPaymentApprovalInput[] = [];
  const out = await requestApprovalFromQuery(
    { query: " weather ", max_amount_usd: 0.5 },
    {
      find: async () =>
        findOut([
          { url: "https://sol.example/w", network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", price_usd: 0.01 },
          { url: "https://pricey.example/w", network: "eip155:8453", price_usd: 2 },
          { url: "https://blocked.example/w", network: "base", price_usd: 0.01 },
          { url: "https://good.example/w", network: "eip155:8453", price_usd: 0.01 },
        ]),
      request: async (input) => {
        asked.push(input);
        if (input.url === "https://blocked.example/w") {
          return { ok: false, refused: true, reason: "no", codes: ["recommendation_not_allow"] };
        }
        return OK_APPROVAL(input.url);
      },
    },
  );
  assert.equal(out.ok, true);
  assert.deepEqual(
    asked.map((a) => a.url),
    ["https://blocked.example/w", "https://good.example/w"],
  );
  // 金額の上限はエージェントの値のまま各候補へ渡す（request 側の関門をそのまま通す）。
  assert.equal(asked[0]!.max_amount_usd, 0.5);
  assert.ok(out.ok && out.found.url === "https://good.example/w");
  assert.ok(out.ok && out.found.rank === 4);
  assert.deepEqual(out.ok && out.found.tried, [{ url: "https://blocked.example/w", codes: ["recommendation_not_allow"] }]);
});

test("#5 query: tries at most FROM_QUERY_MAX_TRIES sellers, then refuses with no_approvable_seller", async () => {
  let n = 0;
  const rows = Array.from({ length: 6 }, (_, i) => ({ url: `https://s${i}.example/w`, network: "eip155:8453", price_usd: 0.01 }));
  const out = await requestApprovalFromQuery(
    { query: "weather" },
    {
      find: async () => findOut(rows),
      request: async () => {
        n += 1;
        return { ok: false, refused: true, reason: "no", codes: ["live_402_not_payable"] };
      },
    },
  );
  assert.equal(n, FROM_QUERY_MAX_TRIES);
  assert.deepEqual(!out.ok && out.codes, ["no_approvable_seller"]);
  assert.equal(!out.ok && out.tried?.length, FROM_QUERY_MAX_TRIES);
});

test("#5 query: passes the user cap to every candidate and skips rows above it", async () => {
  const asked: RequestPaymentApprovalInput[] = [];
  const out = await requestApprovalFromQuery(
    { query: "weather", user_cap: { kind: "cap", atomic: 50_000n } },
    {
      find: async () =>
        findOut([
          { url: "https://over.example/w", network: "eip155:8453", price_usd: 0.06 },
          { url: "https://under.example/w", network: "eip155:8453", price_usd: 0.05 },
        ]),
      request: async (input) => {
        asked.push(input);
        return OK_APPROVAL(input.url);
      },
    },
  );
  assert.ok(out.ok);
  assert.deepEqual(asked.map((a) => a.url), ["https://under.example/w"]);
  assert.deepEqual(asked[0]!.user_cap, { kind: "cap", atomic: 50_000n });
});

test("#5 query: network other than Base and method other than GET refuse before find (same as url path)", async () => {
  let found = 0;
  const deps = {
    find: async () => {
      found += 1;
      return findOut([{ url: "https://good.example/w", network: "eip155:8453", price_usd: 0.01 }]);
    },
    request: async (input: RequestPaymentApprovalInput) => OK_APPROVAL(input.url),
  };
  const sol = await requestApprovalFromQuery({ query: "weather", network: "solana" }, deps);
  assert.deepEqual(!sol.ok && sol.codes, ["unsupported_network"]);
  const bad = await requestApprovalFromQuery({ query: "weather", network: "not-a-chain!!" }, deps);
  assert.deepEqual(!bad.ok && bad.codes, ["invalid_network"]);
  const post = await requestApprovalFromQuery({ query: "weather", method: "POST" }, deps);
  assert.deepEqual(!post.ok && post.codes, ["unsupported_method_for_query"]);
  assert.equal(found, 0);
  const base = await requestApprovalFromQuery({ query: "weather", network: "base", method: "get" }, deps);
  assert.equal(base.ok, true);
});

test("#5 query: an unreadable user cap refuses before find", async () => {
  let found = 0;
  const out = await requestApprovalFromQuery(
    { query: "weather", user_cap: { kind: "invalid" } },
    {
      find: async () => {
        found += 1;
        return findOut([]);
      },
      request: async (input) => OK_APPROVAL(input.url),
    },
  );
  assert.equal(found, 0);
  assert.deepEqual(!out.ok && out.codes, ["invalid_user_approval_cap"]);
});

// ------------------------------------------------------------
// MCP の入口（接続の URL → tool）
// ------------------------------------------------------------

let ipSeq = 0;
async function mcpCall(path: string, args: Record<string, unknown>) {
  const { POST } = await import("@/app/api/mcp/route");
  const req = new NextRequest(`http://localhost:3000${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "x-real-ip": `198.51.100.${(++ipSeq % 200) + 20}`,
      "mcp-protocol-version": "2025-06-18",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "request_payment_approval", arguments: args } }),
  });
  const res = await POST(req);
  const text = await res.text();
  const line = text.includes("data:") ? text.split("\n").find((l) => l.startsWith("data:"))!.slice(5) : text;
  return JSON.parse(line) as { result?: { structuredContent?: Record<string, unknown>; content?: { text: string }[]; isError?: boolean } };
}

test("#8 MCP: approval_max_usd that cannot be read refuses before the DB is needed", async () => {
  const body = await mcpCall("/api/mcp?approval_max_usd=abc", { url: "https://seller.example/x" });
  const sc = body.result?.structuredContent;
  assert.equal(sc?.refused, true);
  assert.deepEqual(sc?.codes, ["invalid_user_approval_cap"]);
});

test("#5 MCP: url and query together are refused", async () => {
  const body = await mcpCall("/api/mcp", { url: "https://seller.example/x", query: "weather" });
  assert.equal(body.result?.isError, true);
  assert.match(body.result?.content?.[0]?.text ?? "", /approval_url_or_query/);
});

test("#5 MCP: query with a non-Base network is refused like url", async () => {
  const body = await mcpCall("/api/mcp", { query: "weather", network: "solana" });
  assert.deepEqual(body.result?.structuredContent?.codes, ["unsupported_network"]);
});

test("#8 MCP: a differently cased approval_max_usd key refuses", async () => {
  const body = await mcpCall("/api/mcp?APPROVAL_MAX_USD=1", { url: "https://seller.example/x" });
  assert.deepEqual(body.result?.structuredContent?.codes, ["invalid_user_approval_cap"]);
});

// 上限 2 USDC に 2.01 USDC の売り手。絞り込みで落とし、値段の書かれていない候補は生の 402 の額で断る（2026-12-23・S1 の残り）。
test("#5 query: a 2.01 USDC seller is refused under a 2 USDC cap, from the agent or from the user, and allowed at 2.01", async () => {
  const seller = { url: "https://two.example/w", network: "eip155:8453", price_usd: 2.01 };
  const run = async (cap: { max_amount_usd?: number; user_cap?: { kind: "cap"; atomic: bigint } }) => {
    const asked: string[] = [];
    const out = await requestApprovalFromQuery(
      { query: "weather", ...cap },
      { find: async () => findOut([seller]), request: async (input) => (asked.push(input.url), OK_APPROVAL(input.url)) },
    );
    return { asked: asked.length, codes: out.ok ? "ok" : out.codes[0] };
  };
  const refused = { asked: 0, codes: "no_approvable_seller" };
  assert.deepEqual(await run({ max_amount_usd: 2 }), refused);
  assert.deepEqual(await run({ user_cap: { kind: "cap", atomic: 2_000_000n } }), refused);
  assert.deepEqual(await run({ max_amount_usd: 5, user_cap: { kind: "cap", atomic: 2_000_000n } }), refused);
  assert.deepEqual(await run({ max_amount_usd: 2, user_cap: { kind: "cap", atomic: 5_000_000n } }), refused);
  assert.deepEqual(await run({ max_amount_usd: 2.01 }), { asked: 1, codes: "ok" });
});

test("#5 query: a seller whose live 402 asks 2.01 USDC opens no approval under a 2 USDC cap, whatever the listing says", async () => {
  const sellerAt = (amount: string) => ({ ...SELLER_ALLOW, verified_terms: { ...(SELLER_ALLOW as { verified_terms: object }).verified_terms, amount } });
  const run = async (cap: { max_amount_usd?: number; user_cap?: { kind: "cap"; atomic: bigint } }, price_usd: number | null) => {
    const { io, calls } = fakeIo();
    io.readLive = (async () => ({
      ok: true,
      body: { http_status: 402 },
      payableAccepts: [{ scheme: "exact", network: TERMS_BASE_NETWORK, amount: "2010000", asset: BASE_USDC, payTo: EOA }],
    })) as unknown as RequestApprovalIo["readLive"];
    const out = await requestApprovalFromQuery(
      { query: "weather", ...cap },
      {
        find: async () => findOut([{ url: "https://api.example.org/x", network: "eip155:8453", price_usd }]),
        request: (input) => requestPaymentApproval(FAKE_DB, NO_DEPS, input, (async () => sellerAt("2010000")) as never, io),
      },
    );
    return { inserted: calls.insert, ok: out.ok, tried: out.ok ? [] : (out.tried ?? []).flatMap((t) => t.codes) };
  };
  for (const price of [null, 0.01]) {
    assert.deepEqual(await run({ max_amount_usd: 2 }, price), { inserted: 0, ok: false, tried: ["amount_above_agent_cap"] });
    assert.deepEqual(await run({ user_cap: { kind: "cap", atomic: 2_000_000n } }, price), { inserted: 0, ok: false, tried: ["amount_above_user_cap"] });
    assert.equal((await run({ max_amount_usd: 2.01 }, price)).inserted, 1);
  }
});
