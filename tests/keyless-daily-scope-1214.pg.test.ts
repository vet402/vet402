// 2026-12-28: 枠は 2 つ（check と decision で 1,000 回、/check のページと MCP の道具で 100 回）。
// 2026-12-14: 鍵なしの日の無料枠に /api/v1/check（GET・HEAD・POST）と /check?url= のページを足す。
// decision・resources/{id}/decision・MCP（check_x402_seller を除く）は main のまま同じ枠。presign・resolve・check_x402_seller は
// 数えない（特命A 12/14）。/check の 402 は x402 の Base だけ（MPP なし）。本物のルートと本物の DB で合格の基準を 1 行ずつ確かめる。
// CDP の facilitator は差し替える（外へ出ない）。
// Run: TEST_DATABASE_URL=postgresql://localhost/<使い捨て> npx tsx --test --test-force-exit --test-concurrency=1 tests/keyless-daily-scope-1214.pg.test.ts
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { keylessVerdictDeps, VERDICT_WORDS, WITH_VERDICT_URL } from "./helpers/keyless-verdict-deps";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("keyless daily scope (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.PROXY_HEADER_SOURCE = "generic";
  process.env.DECISION_KEYLESS_READ = "1";
  process.env.API_KEY_PEPPER = process.env.API_KEY_PEPPER ?? "keyless-daily-scope-pepper";
  process.env.MCP_ENABLED = "true";
  const BASE_PAYTO = "0x1111111111111111111111111111111111111111";
  const CDP_TEST_SECRET = "gwrAzv+S9djcR8qZOUYBHU2R899xB4LyjHEnyHjtWxhGheBgssJP6A3GwOglg5js82tCuMVU9L6sKxgJ1I0RQw==";

  function railsOn() {
    process.env.KEYLESS_DAILY_X402 = "1";
    process.env.PAID_CHECK_BASE_PAYTO = BASE_PAYTO;
    process.env.CDP_API_KEY_ID = "test-key-id";
    process.env.CDP_API_KEY_SECRET = CDP_TEST_SECRET;
  }
  function railsOff() {
    process.env.KEYLESS_DAILY_X402 = "1";
    for (const k of ["PAID_CHECK_BASE_PAYTO", "PAID_CHECK_SOLANA_RECIPIENT", "MPP_SECRET_KEY", "CDP_API_KEY_ID", "CDP_API_KEY_SECRET"]) delete process.env[k];
  }

  async function db() {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    return { db: getDb()!, sql };
  }
  async function reset() {
    await installVerdictDeps();
    const { db: d, sql } = await db();
    await d.execute(sql`TRUNCATE keyless_daily_usage, x402_overage_payments, ip_rate_limits, client_usage_daily`);
  }
  /** 分あたりの枠（60/分/IP）に当たらないよう、日の枠と関係ない桶だけを消す。 */
  async function clearMinuteBuckets() {
    const { db: d, sql } = await db();
    await d.execute(sql`TRUNCATE ip_rate_limits`);
  }
  async function burnFree(ip: string, n = 1000, pool: "check" | "mcp" = "check") {
    const { db: d, sql } = await db();
    const { keylessDailyIpHash } = await import("@/lib/api/keyless-callers");
    const { utcDay } = await import("@/lib/api/keyless-week");
    const { keylessDailyRowId } = await import("@/lib/keyless-daily/usage");
    const hash = keylessDailyRowId((await keylessDailyIpHash(ip))!, pool);
    await d.execute(sql`INSERT INTO keyless_daily_usage (ip_hash, day, count) VALUES (${hash}, ${utcDay()}::date, ${n})
        ON CONFLICT (ip_hash, day) DO UPDATE SET count = ${n}`);
  }
  async function usedCount(ip: string, pool: "check" | "mcp" = "check"): Promise<number> {
    const { readKeylessDailyCount } = await import("@/lib/keyless-daily/usage");
    const { keylessDailyIpHash } = await import("@/lib/api/keyless-callers");
    return (await readKeylessDailyCount((await keylessDailyIpHash(ip))!, pool)) ?? -1;
  }

  // 2026-12-14（特命A 案1）: 上限を超えたら答えを先に引き、判定のある問いだけ 402。既定の問いは判定のある URL にする。
  const decideCalls = { n: 0 };
  async function installVerdictDeps() {
    const { setMcpDepsForTest } = await import("@/lib/mcp/deps");
    const { __setCheckSellerCacheForTests } = await import("@/lib/api/check-seller-cache");
    setMcpDepsForTest(keylessVerdictDeps({ decideCalls }));
    __setCheckSellerCacheForTests(((fn: () => Promise<unknown>) => async () => fn()) as never);
  }
  const NO_VERDICT_URL = "https://nobody-here.example/x";
  const checkReq = (ip: string, headers: Record<string, string> = {}, method = "GET", url = WITH_VERDICT_URL) =>
    new NextRequest(`https://vet402.com/api/v1/check?url=${encodeURIComponent(url)}`, { method, headers: { "x-real-ip": ip, ...headers } });
  const decisionReq = (ip: string, headers: Record<string, string> = {}, url = WITH_VERDICT_URL) =>
    new NextRequest(`https://vet402.com/api/v1/decision?url=${encodeURIComponent(url)}`, { headers: { "x-real-ip": ip, ...headers } });
  /** 402 の本文とヘッダ（PAYMENT-REQUIRED を base64 から戻したものも）に判定の語が無いこと。 */
  async function assertNoVerdictIn402(res: Response, label: string) {
    assert.equal(res.status, 402, label);
    const text = await res.clone().text();
    const pr = res.headers.get("PAYMENT-REQUIRED");
    const decoded = pr ? Buffer.from(pr, "base64").toString("utf8") : "";
    const headerText = [...res.headers.entries()].map(([k, v]) => `${k}: ${v}`).join("\n");
    for (const w of VERDICT_WORDS) {
      assert.ok(!text.includes(w), `${label}: body has ${w}`);
      assert.ok(!decoded.includes(w), `${label}: PAYMENT-REQUIRED has ${w}`);
      assert.ok(!headerText.includes(w), `${label}: headers have ${w}`);
    }
  }
  const resolveReq = (ip: string, headers: Record<string, string> = {}) =>
    new NextRequest("https://vet402.com/api/v1/resolve?q=https://nobody-here.example/x", { headers: { "x-real-ip": ip, ...headers } });
  const mcpCall = (ip: string, tool: string, headers: Record<string, string> = {}) =>
    new NextRequest("http://localhost:3000/api/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        "x-real-ip": ip,
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: tool, arguments: { url: "https://nobody-here.example/x" } } }),
    });
  async function mcpResult(res: Response): Promise<{ isError?: boolean; content: { text: string }[] }> {
    const text = await res.text();
    const line = text.split("\n").find((l) => l.startsWith("data:"));
    return (JSON.parse(line ? line.slice(5) : text) as { result: { isError?: boolean; content: { text: string }[] } }).result;
  }

  test("#1 鍵なし GET /api/v1/check: 1,000 回目まで 200、1,001 回目 402（Base・2000・今の overage の payTo）、get_key_url に ref=", async () => {
    await reset();
    railsOn();
    const { GET } = await import("@/app/api/v1/check/route");
    const ip = "198.51.100.101";
    await burnFree(ip, 900);
    for (let i = 1; i <= 100; i++) {
      if (i % 50 === 0) await clearMinuteBuckets();
      const res = await GET(checkReq(ip));
      assert.equal(res.status, 200, `call ${i}`);
    }
    await clearMinuteBuckets();
    const over = await GET(checkReq(ip));
    assert.equal(over.status, 402);
    const body = await over.json();
    assert.equal(body.error, "keyless_daily_limit");
    assert.equal(body.accepts[0].network, "eip155:8453");
    assert.equal(body.accepts[0].amount, "2000");
    assert.equal(body.accepts[0].payTo.toLowerCase(), BASE_PAYTO);
    assert.match(body.get_key_url, /\/signup\?ref=1c\./, "ref carries the check source c");
    assert.ok(over.headers.get("PAYMENT-REQUIRED"));
    assert.equal(over.headers.get("Access-Control-Allow-Origin"), "*");
    assert.match(over.headers.get("Access-Control-Expose-Headers") ?? "", /PAYMENT-REQUIRED/);
    assert.equal(body.recommendation, undefined, "no answer in the 402");
    assert.equal(body.accepts.length, 1, "Base only");
    assert.equal(over.headers.get("WWW-Authenticate"), null, "no MPP challenge on /check");
    assert.match(body.message, /^Free key-less seller checks \(\/api\/v1\/check\) from this IP are limited to 1,000 per UTC day/);
    assert.equal(body.limit, 1000);
    console.log(`#1 check: 900+100x200 then ${over.status} amount=${body.accepts[0].amount} network=${body.accepts[0].network} ref=${body.get_key_url.includes("ref=1c.")}`);
  });

  test("#2 レールが無いとき: 1,001 回目は 429 keyless_daily_limit、get_key_url に ref=", async () => {
    await reset();
    railsOff();
    const { GET } = await import("@/app/api/v1/check/route");
    const ip = "198.51.100.102";
    await burnFree(ip, 999);
    assert.equal((await GET(checkReq(ip))).status, 200, "the 1,000th call is free");
    const over = await GET(checkReq(ip));
    assert.equal(over.status, 429);
    const body = await over.json();
    assert.equal(body.error, "keyless_daily_limit");
    assert.match(body.get_key_url, /\/signup\?ref=1c\./);
    console.log(`#2 no rails: ${over.status} ${body.error} ref=${body.get_key_url.includes("ref=")}`);
  });

  test("#3 MCP は main のまま: 使い切った IP でも check_x402_seller は数えず答え、ほかの道具は isError と get_key_url", async () => {
    await reset();
    railsOn();
    const { POST } = await import("@/app/api/mcp/route");
    const { keylessDailyMcpGate } = await import("@/lib/keyless-daily/gate");
    const ip = "198.51.100.103";
    await burnFree(ip, 100, "mcp");
    const seller = await mcpResult(await POST(mcpCall(ip, "check_x402_seller")));
    assert.notEqual(seller.isError, true, "check_x402_seller is not counted");
    assert.equal(await usedCount(ip, "mcp"), 100);
    const other = await keylessDailyMcpGate(new Request("http://localhost/api/mcp", { headers: { "x-real-ip": ip } }), "check_my_x402_endpoint");
    assert.equal(other?.isError, true);
    const fields = JSON.parse(other!.content[0].text);
    assert.equal(fields.error, "keyless_daily_limit");
    assert.match(fields.get_key_url, /\/signup\?ref=1m\./);
    assert.match(fields.message, /^Free key-less MCP tool calls/);
    console.log(`#3 mcp at count 100: check_x402_seller isError=${seller.isError === true} check_my_x402_endpoint isError=${other?.isError} ${fields.error} ref=${fields.get_key_url.includes("ref=1m.")}`);
  });

  test("#4 check（GET・HEAD・POST）と decision を混ぜて 1,001 回: 1 つの枠で止まる。presign・resolve・check_x402_seller は数えない", async () => {
    await reset();
    railsOn();
    const checkRoute = await import("@/app/api/v1/check/route");
    const { GET: decisionGET } = await import("@/app/api/v1/decision/route");
    const { GET: resolveGET } = await import("@/app/api/v1/resolve/route");
    const { POST: presignPOST } = await import("@/app/api/v1/check/presign/route");
    const { POST: mcpPOST } = await import("@/app/api/mcp/route");
    const ip = "198.51.100.104";
    await burnFree(ip, 900);
    const presignReq = () =>
      new NextRequest("https://vet402.com/api/v1/check/presign", {
        method: "POST",
        headers: { "x-real-ip": ip, "content-type": "application/json" },
        body: JSON.stringify({ url: "https://nobody-here.example/x", accepts: [{ scheme: "exact", network: "eip155:8453", amount: "1000", payTo: BASE_PAYTO, asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" }], x402Version: 2 }),
      });
    const checkPost = () =>
      new NextRequest("https://vet402.com/api/v1/check", {
        method: "POST",
        headers: { "x-real-ip": ip, "content-type": "application/json" },
        body: JSON.stringify({ url: "https://nobody-here.example/x" }),
      });
    const has = (m: string) => typeof (checkRoute as Record<string, unknown>)[m] === "function";
    const calls: Array<() => Promise<{ ok: boolean; status: number }>> = [
      async () => { const r = await checkRoute.GET(checkReq(ip)); return { ok: r.status === 200, status: r.status }; },
      async () => { const r = await decisionGET(decisionReq(ip)); return { ok: r.status === 200, status: r.status }; },
    ];
    if (has("HEAD")) calls.push(async () => { const r = await (checkRoute as unknown as { HEAD: (q: NextRequest) => Promise<Response> }).HEAD(checkReq(ip, {}, "HEAD")); return { ok: r.status === 200, status: r.status }; });
    for (let i = 0; i < 100; i++) {
      if (i % 40 === 0) await clearMinuteBuckets();
      const out = await calls[i % calls.length]();
      assert.equal(out.ok, true, `call ${i + 1} (${i % calls.length}) got ${out.status}`);
    }
    assert.equal(await usedCount(ip), 1000, "one count across check and decision");
    await clearMinuteBuckets();
    const blocked: number[] = [];
    for (const c of calls) blocked.push((await c()).status);
    assert.ok(blocked.every((st) => st === 402), `every counted route answers 402: ${blocked.join(",")}`);
    // 数えない口: 使い切った IP でも答え、数は 1,000 のまま。resolve は main と同じ public のキャッシュ。
    const ps = await presignPOST(presignReq());
    assert.notEqual(ps.status, 402);
    assert.notEqual(ps.status, 429);
    const rs = await resolveGET(resolveReq(ip));
    assert.equal(rs.status, 200, "resolve is outside the cap");
    assert.doesNotMatch(rs.headers.get("cache-control") ?? "", /private|no-store/);
    const seller = await mcpResult(await mcpPOST(mcpCall(ip, "check_x402_seller")));
    assert.notEqual(seller.isError, true);
    // POST /api/v1/check は答えない口（405）。数えない。
    const post = await (checkRoute as unknown as { POST: (q: NextRequest) => Promise<Response> }).POST(checkPost());
    assert.equal(post.status, 405);
    assert.equal(await usedCount(ip), 1000, "presign, resolve, check_x402_seller and the 405 are not counted");
    console.log(`#4 mixed: routes=${calls.length} (GET${has("HEAD") ? ",HEAD" : ""} check + decision) count=${await usedCount(ip)} then ${blocked.join(",")} post=${post.status} presign=${ps.status} resolve=${rs.status} check_x402_seller isError=${seller.isError === true}`);
  });

  test("#5 有効な鍵付きは 1,001 回目でも 200（check・decision・MCP）、数えない", async () => {
    await reset();
    railsOn();
    const { createApiKey } = await import("@/lib/db/api-keys");
    const { GET: checkGET } = await import("@/app/api/v1/check/route");
    const { GET: decisionGET } = await import("@/app/api/v1/decision/route");
    const { keylessDailyMcpGate } = await import("@/lib/keyless-daily/gate");
    const key = await createApiKey({ plan: "free", name: "scope-1214" });
    const ip = "198.51.100.105";
    await burnFree(ip);
    const auth = { authorization: `Bearer ${key.key}` };
    const statuses = [
      (await checkGET(checkReq(ip, auth))).status,
      (await decisionGET(decisionReq(ip, auth))).status,
    ];
    const mcp = await keylessDailyMcpGate(new Request("http://localhost/api/mcp", { headers: { "x-real-ip": ip, ...auth } }), "check_my_x402_endpoint", { hasValidKey: true });
    assert.deepEqual(statuses, [200, 200]);
    assert.equal(mcp, null);
    assert.equal(await usedCount(ip), 1000, "keyed calls are not counted");
    const bad = await checkGET(checkReq(ip, { authorization: "Bearer not-a-real-key" }));
    assert.equal(bad.status, 402, "a rejected key does not skip the cap");
    console.log(`#5 keyed at 101+: ${statuses.join(",")} mcp isError=${mcp !== null} bogus-key=${bad.status}`);
  });

  test("#8 /check?url= のページの読み: 100 回までは読み（/api/v1/check とは別の枠）、101 回目は判定を描かず枠の理由と鍵の案内（ref は c）", async () => {
    await reset();
    railsOn();
    const { keylessDailyCheckPageGate } = await import("@/lib/keyless-daily/gate");
    const { GET: checkGET } = await import("@/app/api/v1/check/route");
    const { readFileSync } = await import("node:fs");
    const ip = "198.51.100.108";
    const pageReq = () => new Request("http://internal", { headers: { "x-real-ip": ip } });
    await burnFree(ip, 99, "mcp");
    await burnFree(ip, 1000);
    assert.equal((await checkGET(checkReq(ip))).status, 402, "the API count is used up");
    assert.equal((await keylessDailyCheckPageGate(pageReq())).kind, "allowed", "100th page view, with the API count used up");
    assert.equal(await usedCount(ip, "mcp"), 100, "the page has its own count, shared with the MCP tools");
    assert.equal(await usedCount(ip), 1000, "the page does not touch the API count");
    const over = await keylessDailyCheckPageGate(pageReq());
    assert.equal(over.kind, "exceeded");
    const fields = over.kind === "exceeded" ? over.fields : null;
    assert.match(fields!.get_key_url, /\/signup\?ref=1c\./);
    assert.match(fields!.message, /^Free key-less checks on the \/check page/);
    assert.equal(fields!.limit, 100);
    await burnFree(ip, 5);
    assert.equal((await checkGET(checkReq(ip))).status, 200, "the API still answers when the page count is used up");
    // ページは、枠を超えたら readRecordPageCheck を呼ばず、判定のカードの代わりに理由と鍵の案内を描く。
    const page = readFileSync("src/app/check/page.tsx", "utf8");
    assert.match(page, /daily\.kind !== "exceeded" \? await readRecordPageCheck/);
    assert.match(page, /data-testid="check-page-daily-limit"/);
    assert.match(page, /daily\.fields\.get_key_url/);
    console.log(`#8 check page: 100th=allowed 101st=${over.kind} ref=${fields!.get_key_url.includes("ref=1c.")} api-after=200`);
  });

  test("#7 check の 1,001 回目に払う: payTo・額・network は今の decision と同じ、決済 1 回・台帳 1 行（overage:check）", async () => {
    await reset();
    railsOn();
    const { handleKeylessCheckRoute } = await import("@/lib/api/keyless-check-route");
    const { b64json, paymentRequirements, USDC } = await import("@/lib/x402/base-usdc");
    const { privateKeyToAccount } = await import("viem/accounts");
    // 先に decision の 402 と check の 402 の支払い条件を比べる（違えば落ちる）。
    const ipD = "198.51.100.170";
    const ipC = "198.51.100.171";
    await burnFree(ipD);
    await burnFree(ipC);
    const verdict = async () =>
      new Response(JSON.stringify({ recommendation: "ALLOW", canonical_url: "https://example.com/x" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    const d402 = await (await handleKeylessCheckRoute(decisionReq(ipD), "rest:decision", verdict)).json();
    const c402 = await (await handleKeylessCheckRoute(checkReq(ipC), "rest:check", verdict)).json();
    const terms = (b: { accepts: Record<string, unknown>[] }) =>
      b.accepts.map(({ payTo, amount, network, asset, scheme, maxTimeoutSeconds }) => ({ payTo, amount, network, asset, scheme, maxTimeoutSeconds }));
    assert.deepEqual(terms(c402), terms(d402), "check charges what decision charges, to the same payTo on the same network");

    const payer = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
    const now = BigInt(Math.floor(Date.now() / 1000));
    const req = paymentRequirements({ amount: "2000", payTo: BASE_PAYTO });
    const authz = {
      from: payer.address,
      to: BASE_PAYTO as `0x${string}`,
      value: "2000",
      validAfter: (now - 60n).toString(),
      validBefore: (now + 120n).toString(),
      nonce: `0x${randomBytes(32).toString("hex")}` as `0x${string}`, // 支払いの行は消せないので、毎回新しい nonce
    };
    const signature = await payer.signTypedData({
      domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: USDC as `0x${string}` },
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
      message: { ...authz, value: 2000n, validAfter: BigInt(authz.validAfter), validBefore: BigInt(authz.validBefore) },
    });
    const header = b64json({ x402Version: 2, accepted: req, payload: { signature, authorization: authz } });
    const seen: { payTo?: string; amount?: string; network?: string }[] = [];
    let settles = 0;
    const f = mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
      const u = new URL(typeof url === "string" ? url : url instanceof Request ? url.url : url.toString());
      const sent = JSON.parse(String(init?.body ?? "{}")) as { paymentRequirements?: { payTo?: string; amount?: string; network?: string } };
      if (sent.paymentRequirements) seen.push(sent.paymentRequirements);
      if (u.pathname.endsWith("/verify")) return new Response(JSON.stringify({ isValid: true, payer: payer.address }), { status: 200 });
      settles++;
      return new Response(JSON.stringify({ success: true, transaction: `0x${randomBytes(32).toString("hex")}`, network: "eip155:8453", payer: payer.address }), { status: 200 });
    });
    try {
      const paid = await handleKeylessCheckRoute(checkReq(ipC, { "PAYMENT-SIGNATURE": header }), "rest:check", verdict);
      assert.equal(paid.status, 200);
      assert.equal(paid.headers.get("X-Payment-Status"), "settled");
      assert.equal((await paid.json()).recommendation, "ALLOW");
      assert.equal(settles, 1);
      for (const r of seen) {
        assert.equal(String(r.payTo).toLowerCase(), BASE_PAYTO);
        assert.equal(r.amount, "2000");
        assert.equal(r.network, "eip155:8453");
      }
      const { db: d, sql } = await db();
      const rows = (await d.execute(sql`SELECT route, amount_atomic FROM x402_overage_payments`)) as unknown as { rows?: { route: string; amount_atomic: string }[] } | { route: string; amount_atomic: string }[];
      const list = Array.isArray(rows) ? rows : (rows.rows ?? []);
      assert.deepEqual(list.map((r) => [r.route, String(r.amount_atomic)]), [["overage:check", "2000"]]);
      console.log(`#7 paid check: ${paid.status} settles=${settles} facilitator payTo/amount/network=${seen.map((r) => `${r.payTo}/${r.amount}/${r.network}`).join(" ")} ledger=${list.map((r) => r.route).join(",")}`);
    } finally {
      f.mock.restore();
    }
  });

  test("#9 上限を超えたら先に答えを引く: 判定のある問いは 402（判定の語なし）、判定の無い問いは無料の記録なし 200 と get_key_url。check と decision", async () => {
    await reset();
    railsOn();
    const { GET: checkGET } = await import("@/app/api/v1/check/route");
    const { GET: decisionGET } = await import("@/app/api/v1/decision/route");
    const out: string[] = [];
    for (const [name, get, req, ref] of [
      ["check", checkGET, checkReq, "1c."],
      ["decision", decisionGET, (ip: string, h: Record<string, string> = {}, ...rest: unknown[]) => decisionReq(ip, h, rest[1] as string | undefined), "1r."],
    ] as const) {
      const ip = name === "check" ? "198.51.100.109" : "198.51.100.110";
      await burnFree(ip);
      await clearMinuteBuckets();
      const withVerdict = await get((req as (ip: string, h?: Record<string, string>, m?: string, u?: string) => NextRequest)(ip, {}, "GET", WITH_VERDICT_URL));
      await assertNoVerdictIn402(withVerdict, `${name} 101st with a verdict`);
      const body402 = await withVerdict.json();
      assert.equal(body402.error, "keyless_daily_limit");
      const noVerdict = await get((req as (ip: string, h?: Record<string, string>, m?: string, u?: string) => NextRequest)(ip, {}, "GET", NO_VERDICT_URL));
      assert.equal(noVerdict.status, 200, `${name}: no verdict is answered free`);
      const nb = await noVerdict.json();
      assert.equal(nb.not_in_catalog, true);
      assert.equal(nb.recommendation, null);
      assert.ok(String(nb.get_key_url).includes(`ref=${ref}`), `${name}: get_key_url with ref`);
      assert.equal(nb.charged, undefined, "the free answer has no payment fields");
      assert.equal(noVerdict.headers.get("PAYMENT-REQUIRED"), null);
      assert.equal(await usedCount(ip), 1000, "the count stays at the limit");
      out.push(`${name}: verdict=402(no verdict words) no_verdict=200 not_in_catalog get_key_url ref=${ref}`);
    }
    console.log(`#9 answer first: ${out.join(" | ")}`);
  });

  test("#10 上限を超えた呼び手にも分あたりの上限が先に掛かる: 60 回で 429、429 では答えを引かない", async () => {
    await reset();
    railsOn();
    const { GET: checkGET } = await import("@/app/api/v1/check/route");
    const ip = "198.51.100.111";
    await burnFree(ip);
    await clearMinuteBuckets();
    const statuses: number[] = [];
    let decideAt429 = -1;
    for (let i = 0; i < 61; i++) {
      const before = decideCalls.n;
      const res = await checkGET(checkReq(ip, {}, "GET", i % 2 ? NO_VERDICT_URL : WITH_VERDICT_URL));
      statuses.push(res.status);
      if (res.status === 429) decideAt429 = decideCalls.n - before;
    }
    assert.equal(statuses.filter((x) => x === 429).length, 1, `one 429 after 60: ${statuses.slice(-3).join(",")}`);
    assert.equal(statuses[60], 429);
    assert.equal(decideAt429, 0, "the 429 does not read an answer");
    const body = await (await checkGET(checkReq(ip))).json();
    assert.equal(body.error, "rate_limited");
    console.log(`#10 per-minute limit past the daily limit: first 60 = ${[...new Set(statuses.slice(0, 60))].join("/")}, 61st=${statuses[60]}, answer reads on the 429 = ${decideAt429}`);
  });

  test("#11 decision の MPP の先払いで答えが 5xx: 未使用の先払いが 1 行残り、署名は使い済み。表への書き込みが失敗したら署名を戻す", async () => {
    await reset();
    railsOn();
    const { createHmac } = await import("node:crypto");
    const { handleKeylessDailyOveragePayment } = await import("@/lib/keyless-daily/overage-payment");
    const { SOLANA_USDC_MINT } = await import("@/lib/observatory/sol402-payer");
    const { PAID_CHECK_CHALLENGE_TTL_MS } = await import("@/lib/paid-check/config");
    const { db: d, sql } = await db();
    await d.execute(sql`DELETE FROM mpp_unused_prepaid`);
    await d.execute(sql`DELETE FROM mpp_used_signatures WHERE signature LIKE 'sig-unused-1214%'`);
    const SOL_RECIPIENT = "EwWqGE4ZFKLofuestmU4LDdK7XM1N4ALgdZccwYugwGd";
    const SECRET = "test-mpp-secret-key-32bytes!!!!!";
    process.env.PAID_CHECK_SOLANA_RECIPIENT = SOL_RECIPIENT;
    process.env.MPP_SECRET_KEY = SECRET;
    process.env.SOLANA_RPC_URL = "http://127.0.0.1:1/rpc-not-called";
    try {
      const t0 = Date.now();
      const requestB64 = Buffer.from(
        JSON.stringify({ amount: "2000", currency: SOLANA_USDC_MINT, recipient: SOL_RECIPIENT, methodDetails: { supportedModes: ["push"] } }),
      ).toString("base64url");
      const expires = new Date(t0 + PAID_CHECK_CHALLENGE_TTL_MS).toISOString();
      const id = createHmac("sha256", SECRET).update(["vet402.com", "solana", "charge", requestB64, expires].join("|")).digest("base64url");
      const cred = (sig: string) =>
        `Payment ${Buffer.from(
          JSON.stringify({ challenge: { id, realm: "vet402.com", method: "solana", intent: "charge", request: requestB64, expires }, payload: { type: "signature", signature: sig } }),
        ).toString("base64url")}`;
      const mppVerifyDeps = () => ({
        secretKey: SECRET,
        expectedAmount: "2000",
        expectedRecipient: SOL_RECIPIENT,
        rpc: {
          getGenesisHash: async () => "x",
          getSignatureStatus: async () => ({ contextSlot: 1, value: { err: null, confirmationStatus: "finalized", slot: 1 } }),
          getTransaction: async () => ({
            slot: 1,
            blockTime: Math.floor((t0 + 500) / 1000),
            meta: { err: null, preTokenBalances: [], postTokenBalances: [{ accountIndex: 1, mint: SOLANA_USDC_MINT, owner: SOL_RECIPIENT, uiTokenAmount: { amount: "2000" } }] },
            tokenTransfers: [{ destinationIndex: 1, mint: SOLANA_USDC_MINT, amount: "2000" }],
          }),
        } as never,
      });
      const req = (sig: string) =>
        new NextRequest(`https://vet402.com/api/v1/decision?url=${encodeURIComponent(WITH_VERDICT_URL)}`, { headers: { authorization: cred(sig), "x-real-ip": "198.51.100.112" } });
      const fail5xx = async () => new Response(JSON.stringify({ error: "temporarily_unavailable" }), { status: 503, headers: { "content-type": "application/json" } });
      let ledger = 0;
      const res = await handleKeylessDailyOveragePayment(req("sig-unused-1214-a"), {}, "overage:decision", fail5xx, {
        mppVerifyDeps,
        recordOverage: (async () => {
          ledger++;
        }) as never,
      });
      assert.equal(res.status, 503);
      const body = await res.json();
      assert.equal(body.prepaid.status, "unused");
      assert.equal(body.prepaid.refund, "on_request");
      assert.equal(res.headers.get("X-Payment-Status"), "unused_prepaid");
      const rows = (await d.execute(sql`SELECT signature, network, payer, recipient, amount_atomic, route, reason, created_at, refunded_at FROM mpp_unused_prepaid`)) as unknown as { rows?: Record<string, unknown>[] } & Record<string, unknown>[];
      const list = (rows.rows ?? rows) as Record<string, unknown>[];
      assert.equal(list.length, 1);
      assert.equal(list[0].signature, "sig-unused-1214-a");
      assert.equal(list[0].amount_atomic, "2000");
      assert.equal(list[0].recipient, SOL_RECIPIENT);
      assert.equal(list[0].route, "overage:decision");
      assert.equal(list[0].reason, "http_503");
      assert.ok(list[0].created_at);
      assert.equal(list[0].refunded_at, null);
      assert.equal(ledger, 0, "not written to the sales ledger");
      // 返金の手続きに入った後（送金の前に refunded_at を埋める）は、同じ署名で答えは出ない（返金と答えの二重取りは無い）。
      await d.execute(sql`UPDATE mpp_unused_prepaid SET refunded_at = now() WHERE signature = 'sig-unused-1214-a' AND refunded_at IS NULL`);
      const again = await handleKeylessDailyOveragePayment(req("sig-unused-1214-a"), {}, "overage:decision", async () => new Response(JSON.stringify({ recommendation: "ALLOW" }), { status: 200, headers: { "content-type": "application/json" } }), { mppVerifyDeps });
      // 2026-12-23: お金は動いた後なので、402 と支払い条件ではなく 409 で断る。
      assert.equal(again.status, 409);
      assert.equal(again.headers.get("WWW-Authenticate"), null);
      assert.equal((await again.json()).error, "signature_reused");
      // 表に書けないとき: 署名も使い済みにならず、同じ署名で送り直せる。
      await d.execute(sql`ALTER TABLE mpp_unused_prepaid RENAME TO mpp_unused_prepaid_gone`);
      const notRecorded = await handleKeylessDailyOveragePayment(req("sig-unused-1214-b"), {}, "overage:decision", fail5xx, {
        mppVerifyDeps,
      }).finally(() => d.execute(sql`ALTER TABLE mpp_unused_prepaid_gone RENAME TO mpp_unused_prepaid`));
      assert.equal((await notRecorded.json()).prepaid.status, "not_used_retry_same_payment");
      const used = (await d.execute(sql`SELECT count(*)::int AS n FROM mpp_used_signatures WHERE signature = 'sig-unused-1214-b'`)) as unknown as { rows?: { n: number }[] } & { n: number }[];
      assert.equal(((used.rows ?? used) as { n: number }[])[0].n, 0, "not used up");
      console.log(`#11 mpp 5xx: status=${res.status} prepaid=${body.prepaid.status} rows=${list.length} reason=${list[0].reason} amount=${list[0].amount_atomic} sales_ledger=${ledger} same_sig_again=${again.status} signature_reused; table write fails -> not used up, retry same payment`);
    } finally {
      delete process.env.PAID_CHECK_SOLANA_RECIPIENT;
      delete process.env.MPP_SECRET_KEY;
      delete process.env.SOLANA_RPC_URL;
    }
  });

  // 監査5 L1: 上限の先の判定なしの記録なし 200 は、上限前の同じ問いと同じに数える（client_usage_daily・network・週の呼び手）。
  // /check（not_in_catalog・network 付き）、decision（not_in_catalog）、resources/{id}/decision（network 不一致）で、
  // 上限前 1 回と上限の先 1 回の数えた行を並べて一致を確かめる。
  test("#20 判定なしの問い: 上限前と上限の先で client_usage_daily・network・週の呼び手が同じに数える", async () => {
    await reset();
    railsOn();
    const { db: d, sql } = await db();
    const { syncCatalog } = await import("@/lib/observatory/catalog-sync");
    const { parseCatalogItem } = await import("@/lib/observatory/catalog-source");
    const { GET: checkGET } = await import("@/app/api/v1/check/route");
    const { GET: decisionGET } = await import("@/app/api/v1/decision/route");
    const { GET: resolveGET } = await import("@/app/api/v1/resolve/route");
    const { GET: resGET } = await import("@/app/api/v1/resources/[resourceId]/decision/route");
    const rows = (raw: unknown) => (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
    const sellerUrl = "https://l1-audit5.example/v1/search";
    await syncCatalog({
      fetchResult: {
        items: [parseCatalogItem({ resource: sellerUrl, accepts: [{ amount: "10000", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", network: "eip155:8453", payTo: "0x" + "22".repeat(20) }] })],
        totalCount: 1,
        fetchedCount: 1,
        complete: true,
      },
      today: "2026-12-14",
    });
    const rr = await resolveGET(new NextRequest(`https://vet402.com/api/v1/resolve?q=${encodeURIComponent(sellerUrl)}`, { headers: { "x-real-ip": "198.51.100.249" } }));
    const rid = ((await rr.json()) as { resource?: { resource_id?: string } }).resource?.resource_id;
    assert.ok(rid, "resource id");
    // resolve の数え（応答の後に書く）が比べる行に混ざらないよう、書き終わりを待つ。
    await new Promise((r) => setTimeout(r, 400));
    const ua = { "user-agent": "l1-audit5-client/1.0" };
    const snapshot = async (callersWanted: number) => {
      // 数えは応答の後に書く。決まった時間でなく、週の呼び手の行が書かれるまで待つ（書かれなければ落ちる）。resources の入口は数えない。
      const callers = async () => Number(rows(await d.execute(sql`SELECT count(*)::int AS c FROM keyless_caller_days`))[0].c);
      for (let i = 0; i < 100 && (await callers()) < callersWanted; i++) await new Promise((r) => setTimeout(r, 100));
      await new Promise((r) => setTimeout(r, 400));
      assert.equal(await callers(), callersWanted, "週の呼び手の行数");
      const u = rows(await d.execute(sql`SELECT client, route, count::int AS c FROM client_usage_daily ORDER BY client, route`)).map((r) => `${r.client}:${r.route}=${r.c}`);
      const n = rows(await d.execute(sql`SELECT * FROM client_usage_daily_network`)).map((r) => JSON.stringify(Object.fromEntries(Object.entries(r).filter(([k]) => !/day|_at$/.test(k))))).sort();
      const w = rows(await d.execute(sql`SELECT count(*)::int AS c FROM keyless_caller_days`))[0].c;
      return `usage[${u.join(",")}] network[${n.join(",")}] caller_days=${w}`;
    };
    const clear = async () => d.execute(sql`TRUNCATE client_usage_daily, client_usage_daily_network, keyless_caller_days, ip_rate_limits`);
    const cases: [string, (ip: string) => Promise<Response>][] = [
      ["check", (ip) => checkGET(new NextRequest(`https://vet402.com/api/v1/check?url=${encodeURIComponent(NO_VERDICT_URL)}&network=eip155:8453`, { headers: { "x-real-ip": ip, ...ua } }))],
      ["check_network_unmatched", (ip) => checkGET(new NextRequest(`https://vet402.com/api/v1/check?url=${encodeURIComponent(sellerUrl)}&network=solana`, { headers: { "x-real-ip": ip, ...ua } }))],
      ["decision", (ip) => decisionGET(decisionReq(ip, ua, NO_VERDICT_URL))],
      ["resources", (ip) => resGET(new NextRequest(`https://vet402.com/api/v1/resources/${rid}/decision?role=payer&network=solana`, { headers: { "x-real-ip": ip, ...ua } }), { params: Promise.resolve({ resourceId: rid! }) })],
    ];
    const out: string[] = [];
    for (const [name, call] of cases) {
      const ip = `198.51.100.${211 + cases.findIndex(([n]) => n === name)}`;
      await clear();
      await burnFree(ip, 10);
      const under = await call(ip);
      assert.equal(under.status, 200, `${name} under`);
      const callersWanted = name === "resources" ? 0 : 1;
      const underSnap = await snapshot(callersWanted);
      await clear();
      await burnFree(ip, 1000);
      const past = await call(ip);
      assert.equal(past.status, 200, `${name} past`);
      const pastBody = (await past.json()) as Record<string, unknown>;
      assert.match(String(pastBody.get_key_url), /\/signup\?ref=/, `${name}: past-limit no-record 200 carries get_key_url`);
      const pastSnap = await snapshot(callersWanted);
      assert.equal(pastSnap, underSnap, `${name}: usage must match`);
      out.push(`${name}: ${underSnap}`);
    }
    console.log(`#20 no-verdict usage under==past: ${out.join(" | ")}`);
  });
}
