// 承認払いの「次にやること」（ワンストップ S1・2026-12-23）。
// 二重払いを防ぐ決まり: 新しい承認（request_payment_approval）を返してよいのは、
//   署名が無いと記録で分かる時か、前の署名が未使用のまま使えなくなったとチェーンで読めた時だけ。
import { test } from "node:test";
import assert from "node:assert/strict";
import { privateKeyToAccount } from "viem/accounts";
import { getPaymentApproval, type GetApprovalIo } from "@/lib/approve/get";
import { APPROVAL_POLL_SECONDS, nextAfterApprovalRequest } from "@/lib/approve/next-action";
import { APPROVAL_TTL_MS } from "@/lib/approve/constants";
import {
  APPROVAL_EXPIRY_MARGIN_SEC,
  APPROVAL_LATEST_VALID_BEFORE_SEC,
  classifyApprovalAuthorization,
  readBaseAuthorization,
  type AuthorizationRead,
} from "@/lib/approve/authorization-use";
import { newRetrievalToken } from "@/lib/approve/secrets";
import { requestPaymentApproval, type RequestApprovalIo } from "@/lib/approve/request";
import { getApprovalById, type ApprovalRow } from "@/lib/approve/store";
import { verifyApprovalSignature } from "@/lib/approve/verify-signature";
import {
  checkAfterPaymentInput,
  getPaymentApprovalInput,
  getPaymentApprovalOutput,
  nextActionV1Schema,
  requestPaymentApprovalInput,
  requestPaymentApprovalOutput,
} from "@/lib/mcp/schemas";
import { parseAfterPayMcpArgs } from "@/lib/after-pay/handle";
import { BASE_USDC } from "@/lib/observatory/x402-payer";
import { TERMS_BASE_NETWORK } from "../packages/sdk/src/terms-match";

const PAYER = "0x3333333333333333333333333333333333333333";
const PAY_TO = "0x1111111111111111111111111111111111111111";
const NONCE = `0x${"ab".repeat(32)}`;
const HEADER = { name: "PAYMENT-SIGNATURE", value: "c2lnbmVkLWhlYWRlcg==" };
const RECORD = "https://vet402.com/observatory/e/11111111-1111-1111-1111-111111111111";
const APPROVED_AT = new Date("2026-12-23T00:00:00.000Z");
const APPROVED_SEC = APPROVED_AT.getTime() / 1000;
const DEAD_SEC = APPROVED_SEC + APPROVAL_LATEST_VALID_BEFORE_SEC + APPROVAL_EXPIRY_MARGIN_SEC;
const TOKEN = newRetrievalToken();

function row(over: Partial<ApprovalRow> = {}): ApprovalRow {
  return {
    id: "approval-1",
    status: "approved",
    listingUrl: "https://api.example.org/x",
    method: "POST",
    network: TERMS_BASE_NETWORK,
    asset: BASE_USDC,
    amount: "10000",
    payTo: PAY_TO,
    resource: null,
    accepted: {},
    x402Version: 2,
    recommendation: "ALLOW",
    checkAsOf: null,
    expiresAt: new Date("2026-12-23T00:15:00.000Z"),
    createdAt: new Date("2026-12-22T23:59:00.000Z"),
    approvedAt: APPROVED_AT,
    rejectedAt: null,
    payerAddress: PAYER,
    paymentHeaderName: null,
    paymentHeaderValue: null,
    headerClearAt: new Date("2026-12-23T00:10:00.000Z"),
    agentPurpose: null,
    retrievalTokenSha256: TOKEN.sha256Hex,
    eip3009Nonce: NONCE,
    actionTokenSha256: null,
    ...over,
  };
}

const UNSIGNED = { approvedAt: null, payerAddress: null, headerClearAt: null } as const;
const HELD = { paymentHeaderName: HEADER.name, paymentHeaderValue: HEADER.value } as const;

function io(r: ApprovalRow | null, read: () => Promise<AuthorizationRead>, over: Partial<GetApprovalIo> = {}) {
  const calls = { chain: 0, take: 0, order: [] as string[] };
  const value: GetApprovalIo = {
    clearExpired: async () => undefined,
    getRow: async () => r,
    takeHeader: async () => {
      calls.take += 1;
      calls.order.push("take");
      return HEADER;
    },
    withholdHeader: async () => {
      calls.order.push("withhold");
      return true;
    },
    nowSec: () => APPROVED_SEC + 5,
    recordUrl: async () => {
      calls.order.push("record");
      return RECORD;
    },
    readAuthorization: async () => {
      calls.chain += 1;
      return read();
    },
    ...over,
  };
  return { io: value, calls };
}

const noChain = async (): Promise<AuthorizationRead> => {
  throw new Error("chain must not be read here");
};

async function get(r: ApprovalRow, read: () => Promise<AuthorizationRead> = noChain, token: string | undefined = TOKEN.token, over: Partial<GetApprovalIo> = {}) {
  const f = io(r, read, over);
  const out = await getPaymentApproval({} as never, r.id, token, f.io);
  assert.notEqual(out, "missing");
  if (out === "missing") throw new Error("unreachable");
  // どの答えも MCP の outputSchema（strict）と一致する。
  getPaymentApprovalOutput.parse(out);
  return { out, calls: f.calls };
}

const V1_KEYS = Object.keys(nextActionV1Schema.shape);
const NEW_APPROVAL = "request_payment_approval";

test("next_action keeps every key of the existing NextActionV1 shape", async () => {
  const { out } = await get(row({ ...UNSIGNED, status: "pending" }));
  for (const k of V1_KEYS) assert.ok(k in out.next_action, k);
  assert.equal(out.next_action.sdk_call, null);
  assert.equal(out.next_action.protect_recommended, false);
});

/** 本物の requestPaymentApproval を、ALLOW の売り手と読めた 402（どちらも偽物）で通す。 */
function openApproval(url: string) {
  const seller = {
    canonical_url: url,
    method: "GET",
    not_in_catalog: false,
    recommendation: "ALLOW",
    verified_terms: { purchase_id: "p1", pay_to: PAY_TO, asset: BASE_USDC, amount: "10000", decimals: 6, network: TERMS_BASE_NETWORK, scheme: "exact", protocol: "x402", verified_at: "2026-01-01T00:00:00.000Z" },
    verified_pay_to_by_network: [{ network: TERMS_BASE_NETWORK, pay_to: PAY_TO, purchase_id: "p1", verified_at: "2026-01-01T00:00:00.000Z" }],
    as_of: "2026-01-01T00:00:00.000Z",
  };
  const requestIo = {
    readLive: async () => ({ ok: true, body: { http_status: 402 }, payableAccepts: [{ scheme: "exact", network: TERMS_BASE_NETWORK, amount: "10000", asset: BASE_USDC, payTo: PAY_TO }] }),
    insert: async () => "id",
  } as unknown as RequestApprovalIo;
  return requestPaymentApproval({} as never, {} as never, { url }, (async () => seller) as never, requestIo);
}

for (const args of [{ url: "https://api.example.org/x" }, { query: "weather" }]) {
  test(`MCP entry (${Object.keys(args)[0]}): a successful request passes the server's own outputSchema check and carries next_action`, async () => {
    // 本番の route と同じ MCP のサーバー。route の前段（回数の枠）は DB を使うので通さない。
    const { createMcpHandler } = await import("mcp-handler");
    const { registerVet402Tools } = await import("@/lib/mcp/tools");
    const { productionMcpDeps } = await import("@/lib/mcp/deps");
    const { __setDbForTests } = await import("@/lib/db/client");
    const listing = {
      observatoryId: "00000000-0000-4000-8000-0000000000a1",
      resourceKey: "https://weather.example/v1",
      url: "https://weather.example/v1",
      description: "Hourly weather JSON. Price is per request.",
      priceAmount: "10000",
      network: "eip155:8453",
      delivered30d: 10,
      paidAttempts30d: 10,
      resultUnseen30d: 0,
      lastAttemptAt: "2026-12-01T00:00:00.000Z",
    };
    const deps = {
      ...productionMcpDeps(),
      findAlternatives: (async () => ({ fetchedAt: "2026-12-01T00:00:00.000Z", listings: [listing] })) as never,
      findUntested: (async () => []) as never,
      checkFindRows: (async (rows: { observatoryId: string }[]) => new Map(rows.map((r) => [r.observatoryId, { recommendation: "ALLOW" as const, reason_codes: [], checked_at: null }]))) as never,
      requestApproval: (async (_db, _deps, input) => openApproval(input.url)) as typeof requestPaymentApproval,
    };
    const handler = createMcpHandler((server) => registerVet402Tools(server, deps, { unavailable: false }), {
      serverInfo: { name: "t", version: "1.0.0" },
    });
    __setDbForTests({});
    try {
      const res = await handler(
        new Request("http://localhost:3000/api/mcp", {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "request_payment_approval", arguments: args } }),
        }),
      );
      const text = await res.text();
      const line = text.split("\n").find((l) => l.startsWith("data:"));
      const result = JSON.parse(line ? line.slice(5) : text).result as { isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, unknown> };
      assert.notEqual(result.isError, true, result.content[0]?.text);
      assert.equal(result.structuredContent?.status, "pending", result.content[0]?.text);
      assert.match(String(result.structuredContent?.approval_url), /^https:\/\/vet402\.com\/approve\//);
      assert.ok(result.structuredContent?.next_action);
    } finally {
      __setDbForTests(null);
    }
  });
}

test("a signature that lands while the row is being expired wins: never reported as expired and unsigned", async () => {
  const stale = row({ ...UNSIGNED, status: "pending", expiresAt: new Date(Date.now() - 1_000) });
  const signed = row({ ...HELD, headerClearAt: new Date(Date.now() + 60_000) });
  const dbWith = (closedRows: { id: string }[]) => {
    const reads = [[stale], [signed]];
    return {
      select: () => ({ from: () => ({ where: () => ({ limit: async () => reads.shift() ?? [] }) }) }),
      update: () => ({ set: () => ({ where: () => ({ returning: async () => closedRows }) }) }),
    } as never;
  };
  assert.equal((await getApprovalById(dbWith([]), "approval-1"))?.status, "approved");
  assert.equal((await getApprovalById(dbWith([{ id: "approval-1" }]), "approval-1"))?.status, "expired");
});

test("a row read again after losing the race follows the same 10 minute rule for its header", async () => {
  const stale = row({ ...UNSIGNED, status: "pending", expiresAt: new Date(Date.now() - 1_000) });
  const read = async (clearsInMs: number) => {
    const reads = [[stale], [row({ ...HELD, headerClearAt: new Date(Date.now() + clearsInMs) })]];
    const sets: Record<string, unknown>[] = [];
    const db = {
      select: () => ({ from: () => ({ where: () => ({ limit: async () => reads.shift() ?? [] }) }) }),
      update: () => ({ set: (v: Record<string, unknown>) => (sets.push(v), { where: () => Object.assign(Promise.resolve(), { returning: async () => [] }) }) }),
    } as never;
    return { got: await getApprovalById(db, "approval-1"), sets };
  };
  const cleared = { paymentHeaderName: null, paymentHeaderValue: null };
  const late = await read(-1);
  assert.equal(late.got?.status, "approved");
  assert.equal(late.got?.paymentHeaderValue, null);
  assert.deepEqual(late.sets, [{ status: "expired" }, cleared]);
  const fresh = await read(60_000);
  assert.equal(fresh.got?.paymentHeaderValue, HEADER.value);
  assert.deepEqual(fresh.sets, [{ status: "expired" }]);
});

test("the wait after the latest possible validBefore is 60 seconds (written as numbers, so a changed constant fails)", () => {
  const at = (blockTimestamp: number) => classifyApprovalAuthorization(row(), { used: false, blockTimestamp }).kind;
  assert.equal(at(APPROVED_SEC + 660 + 59), "unused_live");
  assert.equal(at(APPROVED_SEC + 660 + 60 + 1), "unused_expired");
});

test("waiting out the whole approval window stays far below the free daily cap of 100 calls", () => {
  assert.ok(APPROVAL_TTL_MS / 1000 / APPROVAL_POLL_SECONDS <= 30);
});

test("request success: show approval_url, then get_payment_approval with id and retrieval_token", async () => {
  const out = await openApproval("https://api.example.org/x");
  assert.ok(out.ok);
  const { ok, ...body } = out;
  assert.equal(ok, true);
  requestPaymentApprovalOutput.parse(body);
  // 今までの欄は同じ名前と意味のまま。
  assert.equal(body.approval_url, `https://vet402.com/approve/${body.approval_id}`);
  assert.deepEqual(body.poll, { tool: "get_payment_approval", id: body.approval_id });
  assert.equal(body.status, "pending");
  assert.equal(body.next_action.action_kind, "call_mcp_tool");
  assert.equal(body.next_action.mcp_tool, "get_payment_approval");
  assert.deepEqual(body.next_action.mcp_args, { id: body.approval_id, retrieval_token: body.retrieval_token });
  assert.deepEqual(body.next_action.mcp_args_needed, []);
  assert.ok((body.next_action.retry_after_seconds ?? 0) > 0);
  assert.equal(body.next_action.reason_code, "open_approval_url");
  assert.match(body.next_step, /approval_url/);
  getPaymentApprovalInput.strict().parse(body.next_action.mcp_args);
});

test("pending: wait, then the same tool", async () => {
  const { out, calls } = await get(row({ ...UNSIGNED, status: "pending" }));
  assert.equal(out.next_action.mcp_tool, "get_payment_approval");
  assert.deepEqual(out.next_action.mcp_args, { id: "approval-1" });
  assert.deepEqual(out.next_action.mcp_args_needed, ["retrieval_token"]);
  assert.ok((out.next_action.retry_after_seconds ?? 0) >= 5);
  assert.equal(calls.chain, 0);
});

test("approved with the header: one seller call, then check_after_payment with argument names it accepts", async () => {
  const { out, calls } = await get(row(HELD));
  assert.deepEqual(out.payment_header, HEADER);
  assert.equal(out.next_action.action_kind, "call_standard_x402");
  assert.equal(out.next_action.mcp_tool, "check_after_payment");
  assert.deepEqual(out.next_action.mcp_args_needed, ["payment_response"]);
  assert.equal(calls.chain, 0);
  const args = {
    ...out.next_action.mcp_args,
    payment_response: Buffer.from(JSON.stringify({ success: true, transaction: `0x${"1".repeat(64)}`, network: "eip155:8453", payer: PAYER })).toString("base64"),
  };
  const parsed = parseAfterPayMcpArgs(checkAfterPaymentInput.strict().parse(args));
  assert.ok(parsed.ok);
  assert.ok(parsed.ok && parsed.value.url === "https://api.example.org/x" && parsed.value.method === "POST" && parsed.value.payer === PAYER);
  // 終わりの手: 記録ページと、届いたは AI 自身が見た HTTP の結果だという説明。
  assert.equal(out.record_url, RECORD);
  assert.match(out.next_step, /record_url/);
  assert.match(out.next_step, /your own HTTP/);
  assert.match(out.next_step, /PAYMENT-RESPONSE/);
});

test("the header is taken last: a slow or failing record lookup does not lose it", async () => {
  const ok = await get(row(HELD));
  assert.deepEqual(ok.calls.order, ["record", "take"]);
  const failing = await get(row(HELD), noChain, TOKEN.token, {
    recordUrl: async () => {
      throw new Error("db");
    },
  });
  assert.deepEqual(failing.out.payment_header, HEADER);
  assert.equal(failing.out.record_url, null);
  const hanging = await get(row(HELD), noChain, TOKEN.token, { recordUrl: () => new Promise(() => undefined) });
  assert.deepEqual(hanging.out.payment_header, HEADER);
  assert.equal(hanging.out.record_url, null);
});

test("approved with a missing or wrong token: ask for the token, read no chain, take no header, open no new approval", async () => {
  for (const token of ["", newRetrievalToken().token]) {
    for (const r of [row(HELD), row()]) {
      const { out, calls } = await get(r, noChain, token);
      assert.equal(out.payment_header, null);
      assert.equal(out.next_action.reason_code, "retrieval_token_required");
      assert.equal(out.next_action.mcp_tool, "get_payment_approval");
      assert.deepEqual(out.next_action.mcp_args_needed, ["retrieval_token"]);
      assert.equal(calls.chain, 0);
      assert.equal(calls.take, 0);
    }
  }
});

test("header gone, authorization used: do not pay again, read the record", async () => {
  // 使用済みは、期限の前でも後でも使用済み。
  for (const blockTimestamp of [APPROVED_SEC + 5, DEAD_SEC + 1_000]) {
    const { out } = await get(row(), async () => ({ used: true, blockTimestamp }));
    assert.equal(out.next_action.reason_code, "authorization_used");
    assert.equal(out.next_action.mcp_tool, "check_after_payment");
    assert.match(out.next_step, /Do not pay again/);
    assert.equal(out.record_url, RECORD);
  }
});

test("header gone, unused and past every possible validBefore: a new approval is allowed", async () => {
  const { out } = await get(row(), async () => ({ used: false, blockTimestamp: DEAD_SEC }));
  assert.equal(out.next_action.reason_code, "authorization_unused_expired");
  assert.equal(out.next_action.mcp_tool, NEW_APPROVAL);
  assert.deepEqual(out.next_action.mcp_args, { url: "https://api.example.org/x", method: "POST" });
  requestPaymentApprovalInput.strict().parse(out.next_action.mcp_args);
});

test("header gone, unused and still inside the window: wait until the chain passes it", async () => {
  for (const [ts, wait] of [
    [APPROVED_SEC + 10, DEAD_SEC - APPROVED_SEC - 10],
    [DEAD_SEC - 1, 5],
  ] as const) {
    const { out } = await get(row(), async () => ({ used: false, blockTimestamp: ts }));
    assert.equal(out.next_action.reason_code, "authorization_unused_live");
    assert.equal(out.next_action.mcp_tool, "get_payment_approval");
    assert.equal(out.next_action.retry_after_seconds, wait);
  }
});

test("header gone, chain unreadable (null, throw, hang): do not pay again", async () => {
  const reads: (() => Promise<AuthorizationRead>)[] = [
    async () => null,
    async () => {
      throw new Error("rpc down");
    },
    () => new Promise(() => undefined),
    async () => ({ used: false, blockTimestamp: Number.NaN }),
  ];
  for (const read of reads) {
    const { out } = await get(row(), read);
    assert.equal(out.next_action.reason_code, "authorization_unreadable");
    assert.equal(out.next_action.mcp_tool, "get_payment_approval");
    assert.match(out.next_step, /Do not pay again/);
  }
});

test("header gone, row without payer, nonce or approval time: do not pay again and say why", async () => {
  for (const over of [
    { payerAddress: null },
    { eip3009Nonce: null },
    { approvedAt: null },
    { payerAddress: "0x12" },
    { network: "eip155:137" },
    { asset: PAY_TO },
  ]) {
    const { out, calls } = await get(row(over), async () => ({ used: false, blockTimestamp: DEAD_SEC + 9_999 }));
    assert.equal(out.next_action.action_kind, "abort", JSON.stringify(over));
    assert.equal(out.next_action.mcp_tool, null);
    assert.equal(out.next_action.reason_code, "authorization_record_incomplete");
    assert.equal(calls.chain, 0);
  }
});

test("expired and rejected: a new approval is allowed only when the row shows no signature", async () => {
  for (const status of ["expired", "rejected"] as const) {
    const { out } = await get(row({ ...UNSIGNED, status }));
    assert.equal(out.next_action.mcp_tool, NEW_APPROVAL);
    assert.equal(out.next_action.reason_code, status === "expired" ? "approval_expired_unsigned" : "approval_rejected_unsigned");
    for (const trace of [{ approvedAt: APPROVED_AT }, { payerAddress: PAYER }, { paymentHeaderValue: "x" }]) {
      const bad = await get(row({ ...UNSIGNED, status, ...trace }));
      assert.equal(bad.out.next_action.action_kind, "abort");
      assert.equal(bad.out.next_action.mcp_tool, null);
    }
  }
});

test("no double payment: across every state, a new approval appears exactly when no old signature can still pay", async () => {
  const reads: AuthorizationRead[] = [null];
  for (const used of [true, false]) for (const d of [-700, -61, -60, -1, 0, 1, 5_000]) reads.push({ used, blockTimestamp: DEAD_SEC + d });
  for (const status of ["pending", "approved", "expired", "rejected"] as const) {
    for (const signed of [true, false]) {
      for (const held of [true, false]) {
        for (const token of [TOKEN.token, ""]) {
          for (const read of reads) {
            const r = row({ ...(signed ? {} : UNSIGNED), ...(held ? HELD : {}), status });
            const { out } = await get(r, async () => read, token);
            const unsignedForSure = (status === "expired" || status === "rejected") && !signed && !held;
            const provenDead = status === "approved" && signed && !held && token !== "" && read !== null && !read.used && read.blockTimestamp >= DEAD_SEC;
            assert.equal(out.next_action.mcp_tool === NEW_APPROVAL, unsignedForSure || provenDead, JSON.stringify({ status, signed, held, token: token !== "", read }));
          }
        }
      }
    }
  }
});

test("a second poll that loses the race for the header reads the chain and does not offer a new approval", async () => {
  const { out } = await get(row(HELD), async () => ({ used: false, blockTimestamp: APPROVED_SEC + 3 }), TOKEN.token, { takeHeader: async () => null });
  assert.equal(out.payment_header, null);
  assert.equal(out.next_action.reason_code, "authorization_unused_live");
});

test("get answers carry no nonce, no token, and the signed header in payment_header alone", async () => {
  const reads: AuthorizationRead[] = [null, { used: true, blockTimestamp: DEAD_SEC }, { used: false, blockTimestamp: DEAD_SEC }, { used: false, blockTimestamp: APPROVED_SEC }];
  for (const read of reads) {
    for (const r of [row(), row(HELD), row({ ...UNSIGNED, status: "pending" })]) {
      const { out } = await get(r, async () => read);
      const { payment_header, ...rest } = out;
      const text = JSON.stringify(rest);
      assert.ok(!text.includes(NONCE) && !text.includes(TOKEN.token) && !text.includes(TOKEN.sha256Hex) && !text.includes(HEADER.value), text);
      assert.ok(payment_header === null || payment_header.value === HEADER.value);
    }
  }
});

test("existing get fields keep their names and values", async () => {
  const { out } = await get(row(HELD));
  const { next_action, next_step, record_url, ...old } = out;
  assert.ok(next_action && next_step && record_url);
  assert.deepEqual(old, {
    id: "approval-1",
    status: "approved",
    listing_url: "https://api.example.org/x",
    method: "POST",
    network: TERMS_BASE_NETWORK,
    asset: BASE_USDC,
    amount: "10000",
    pay_to: PAY_TO,
    expires_at: "2026-12-23T00:15:00.000Z",
    approved_at: "2026-12-23T00:00:00.000Z",
    payer_address: PAYER,
    payment_header: HEADER,
    after_pay: old.after_pay,
  });
  assert.deepEqual(Object.keys(old.after_pay), ["check_payment_proof", "check_after_payment", "get_purchase_receipts"]);
});

test("the validBefore bound is the latest one the signature check accepts", async () => {
  const account = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
  const now = 1_800_000_000;
  const verify = async (validBefore: number) => {
    const message = { from: account.address, to: PAY_TO, value: 10_000n, validAfter: BigInt(now), validBefore: BigInt(validBefore), nonce: NONCE } as const;
    const signature = await account.signTypedData({
      domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: BASE_USDC as `0x${string}` },
      types: {
        TransferWithAuthorization: [
          { name: "from", type: "address" },
          { name: "to", type: "address" },
          { name: "value", type: "uint256" },
          { name: "validAfter", type: "uint256" },
          { name: "validBefore", type: "uint256" },
          { name: "nonce", type: "bytes32" },
        ],
      },
      primaryType: "TransferWithAuthorization",
      message: message as never,
    });
    return verifyApprovalSignature(
      { network: TERMS_BASE_NETWORK, asset: BASE_USDC, amount: "10000", payTo: PAY_TO },
      { signature, authorization: { from: account.address, to: PAY_TO, value: "10000", validAfter: String(now), validBefore: String(validBefore), nonce: NONCE } },
      now,
    );
  };
  assert.equal(await verify(now + APPROVAL_LATEST_VALID_BEFORE_SEC), true);
  assert.equal(await verify(now + APPROVAL_LATEST_VALID_BEFORE_SEC + 1), false);
});

test("classify itself refuses a row with missing values, whatever the chain says", () => {
  assert.equal(classifyApprovalAuthorization(row({ payerAddress: null }), { used: false, blockTimestamp: DEAD_SEC + 9_999 }).kind, "record_incomplete");
});

test("classify rounds a fractional approval time up", () => {
  const r = row({ approvedAt: new Date(APPROVED_AT.getTime() + 1) });
  assert.equal(classifyApprovalAuthorization(r, { used: false, blockTimestamp: DEAD_SEC }).kind, "unused_live");
  assert.equal(classifyApprovalAuthorization(r, { used: false, blockTimestamp: DEAD_SEC + 1 }).kind, "unused_expired");
});

test("the Base reader pins the state to the block whose time it returns, and refuses another chain", async () => {
  const asked: unknown[] = [];
  const client = (chainId: number, state: unknown) =>
    ({
      getChainId: async () => chainId,
      getBlock: async () => ({ number: 77n, timestamp: 1_800_000_000n }),
      readContract: async (args: Record<string, unknown>) => {
        asked.push(args);
        if (state instanceof Error) throw state;
        return state;
      },
    }) as never;
  const input = { payer: PAYER as `0x${string}`, nonce: NONCE as `0x${string}` };
  assert.deepEqual(await readBaseAuthorization(input, client(8453, true)), { used: true, blockTimestamp: 1_800_000_000 });
  const args = asked[0] as { blockNumber: bigint; address: string; functionName: string; args: string[] };
  assert.equal(args.blockNumber, 77n);
  assert.equal(args.address.toLowerCase(), BASE_USDC.toLowerCase());
  assert.equal(args.functionName, "authorizationState");
  assert.deepEqual(args.args, [PAYER, NONCE]);
  assert.equal(await readBaseAuthorization(input, client(84532, false)), null);
  await assert.rejects(readBaseAuthorization(input, client(8453, "0x")));
});

test("nextAfterApprovalRequest is a plain function of id and token", () => {
  const { next_action } = nextAfterApprovalRequest({ id: "a", retrievalToken: "t" });
  assert.deepEqual(next_action.mcp_args, { id: "a", retrieval_token: "t" });
});

// ------------------------------------------------------------
// 残りの短いヘッダは渡さない（2026-12-23 の独立点検 低1: 残り -1 秒のヘッダが pay_seller_once で出た）
// ------------------------------------------------------------

const heldUntil = (validBefore: unknown) => ({
  paymentHeaderName: HEADER.name,
  paymentHeaderValue: Buffer.from(JSON.stringify({ x402Version: 2, payload: { signature: "0x", authorization: { validBefore } } })).toString("base64"),
});

test("a header with under 60 seconds left is not handed out, and a new approval is offered", async () => {
  for (const left of [59, 0, -1, -600]) {
    const { out, calls } = await get(row(heldUntil(String(APPROVED_SEC + 5 + left))));
    assert.equal(out.payment_header, null, `${left}`);
    assert.equal(out.next_action.reason_code, "authorization_ran_out_unreturned");
    assert.equal(out.next_action.mcp_tool, NEW_APPROVAL);
    assert.deepEqual(out.next_action.mcp_args, { url: "https://api.example.org/x", method: "POST" });
    requestPaymentApprovalInput.strict().parse(out.next_action.mcp_args);
    assert.deepEqual(calls.order, ["record", "withhold"], "the header is made unreachable and is never taken");
    assert.equal(calls.chain, 0);
  }
  const { out, calls } = await get(row(heldUntil(String(APPROVED_SEC + 5 + 60))));
  assert.ok(out.payment_header);
  assert.equal(out.next_action.reason_code, "pay_seller_once");
  assert.deepEqual(calls.order, ["record", "take"]);
});

test("a short header that another call already took: no new approval, the chain decides", async () => {
  const { out } = await get(row(heldUntil(String(APPROVED_SEC + 10))), async () => ({ used: false, blockTimestamp: APPROVED_SEC + 6 }), TOKEN.token, { withholdHeader: async () => false });
  assert.equal(out.payment_header, null);
  assert.equal(out.next_action.reason_code, "authorization_unused_live");
});

test("a short header and a missing token: the header is left alone", async () => {
  const { out, calls } = await get(row(heldUntil(String(APPROVED_SEC + 10))), noChain, "");
  assert.equal(out.next_action.reason_code, "retrieval_token_required");
  assert.deepEqual(calls.order, []);
});

test("the live 402 accept that cannot go back in a header is refused before an approval is opened", async () => {
  const accept = { scheme: "exact", network: TERMS_BASE_NETWORK, amount: "10000", asset: BASE_USDC, payTo: PAY_TO, extra: { name: "USD Coin", version: "2" } };
  const inserted: Record<string, unknown>[] = [];
  const open = (description: string) => {
    const seller = { not_in_catalog: false, recommendation: "ALLOW", verified_terms: { pay_to: PAY_TO, asset: BASE_USDC, amount: "10000", decimals: 6, network: TERMS_BASE_NETWORK, scheme: "exact" }, as_of: null };
    return requestPaymentApproval({} as never, {} as never, { url: "https://api.example.org/x" }, (async () => seller) as never, {
      readLive: async () => ({ ok: true, body: { http_status: 402 }, payableAccepts: [{ ...accept, x402Version: 2, asWritten: { ...accept, description } }] }),
      insert: async (_db: unknown, r: Record<string, unknown>) => void inserted.push(r),
    } as unknown as RequestApprovalIo);
  };
  const refused = await open("x".repeat(5_000));
  assert.ok(!refused.ok && refused.codes[0] === "accept_not_returnable", JSON.stringify(refused));
  assert.equal(inserted.length, 0);
  assert.ok((await open("weather")).ok);
  assert.deepEqual(inserted[0]!.accepted, { ...accept, description: "weather" });
});
