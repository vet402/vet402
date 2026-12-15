// ============================================================
// 鍵つき・有料の呼び出しも、鍵なしと同じ client の名前で日次に数える（2026-12-07・WORK_ORDERS「配布物ごとに
// 鍵なし → 鍵つき → 有料を UTC 週1枚で数える」）。
//
// 鍵なしは client_usage_daily（client-usage.ts）。ここは別の表に分ける（同じ表に足すと鍵なしの公開の数が変わる）:
//   client_usage_keyed_daily (day, client, route, count)
//       … 有効な鍵で 200 を返した呼び出し。route は decision・resolve・rest:check・rest:decision（safePay は rest:safepay）
//         2026-12-14 から、鍵で通る他の口（KEYED_REST_USAGE_ROUTES・2xx）と、鍵つきの MCP の道具の呼び出し（mcp:<道具>・
//         鍵なしと同じ数える道具だけ）も足す。前者は withKeyedUsage がルートの出口で 1 か所で数える。
//   api_key_entry (api_key_id, client, route, first_day)
//       … 鍵ごとの入口。この記録を始めた後の、その鍵の最初の鍵つきの呼び出しの client を 1 回だけ書く
//         （ON CONFLICT DO NOTHING）。「その週に初めて使われた鍵」は api_keys.first_used_at の週で数え、
//         入口の client に寄せる（client-usage-weekly.ts）。
//   client_usage_paid_daily (day, client, route, rail, count, amount_atomic)
//       … x402 / MPP で払われて答えた呼び出し（X-Payment-Status: settled の 200）。決済の経路は変えない。
//         応答の後に、応答のヘッダだけを読んで足す。
// 保存するのは決まった client の名前（clientUsageLabel）と件数・額と、鍵の内部 id（api_key_entry だけ。
// 鍵の値・ハッシュではない）。UA の生の文字列・IP・URL・クエリ・Referer は保存しない。
//
// 規則は client-usage.ts と同じ: 書き込みは応答の後（runAfterResponse）、失敗はログへ出して捨てる（表が無くても応答は
// 変わらない）、数えるのは 200 だけ。1 日の版つきの client の種類は MAX_CLIENTS_PER_DAY で止める。
// ============================================================
import { withQuotaNoticeBody } from "./quota-notice";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { runAfterResponse } from "@/lib/util/after-response";
import { logAndSwallowSafe } from "@/lib/util/log-safe";
import { UUID_RE } from "@/lib/validation/uuid";
import {
  MAX_CLIENTS_PER_DAY,
  clientUsageLabel,
  clientUsageOverflowLabel,
  isOwnPageRequest,
  usageRouteFor,
  type ClientUsageRoute,
  type KeyedRestUsageRoute,
  type McpUsageRoute,
} from "@/lib/api/client-usage";
import { keyedRequestResult } from "@/lib/api/keyed-request";

/** 鍵つきで数える route。鍵なしの route 名と同じ語を使う（表が別なので混ざらない）。 */
export type KeyedUsageRoute =
  | Extract<ClientUsageRoute, "resolve" | "decision" | "rest:check" | "rest:decision">
  | KeyedRestUsageRoute
  | Exclude<McpUsageRoute, "mcp:initialize">;

/** 有料で数える route。x402_overage_payments.route と同じ語。 */
export type PaidUsageRoute =
  | "paid:check"
  | "paid:priority-retest"
  | "overage:decision"
  | "overage:resource-decision"
  | "overage:check";

export type PaidRail = "x402" | "mpp";

const AMOUNT_RE = /^[0-9]{1,30}$/;

function dayOf(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/** client_usage_keyed_daily に 1 件。種類の上限は client_usage_daily と同じ規則で、この表の中で数える。 */
export function upsertKeyedClientUsage(client: string, route: ClientUsageRoute, now: Date = new Date()): Promise<void> {
  let db: ReturnType<typeof getDb>;
  try {
    db = getDb();
  } catch (error) {
    logAndSwallowSafe("client_usage_keyed.record")(error);
    return Promise.resolve();
  }
  if (!db) return Promise.resolve();
  const day = dayOf(now);
  const overflow = clientUsageOverflowLabel(client);
  let pending: PromiseLike<unknown>;
  try {
    pending = db.execute(
      sql`INSERT INTO client_usage_keyed_daily (day, client, route, count)
          SELECT ${day}::date,
                 CASE WHEN EXISTS (SELECT 1 FROM client_usage_keyed_daily WHERE day = ${day}::date AND client = ${client})
                        OR (SELECT count(DISTINCT client) FROM client_usage_keyed_daily
                             WHERE day = ${day}::date AND position('/' in client) > 0 AND client NOT LIKE '%/other') < ${MAX_CLIENTS_PER_DAY}
                      THEN ${client} ELSE ${overflow} END,
                 ${route}, 1
          ON CONFLICT (day, client, route) DO UPDATE SET count = client_usage_keyed_daily.count + 1`,
    );
  } catch (error) {
    logAndSwallowSafe("client_usage_keyed.record")(error);
    return Promise.resolve();
  }
  return Promise.resolve(pending)
    .then(() => undefined)
    .catch(logAndSwallowSafe("client_usage_keyed.record"));
}

/**
 * 鍵の入口を 1 回だけ書く。client は上限を超えた版なら `<名前>/other` に寄せる（入口の client の種類も増やさない）。
 * 2 回目以降は ON CONFLICT DO NOTHING で何も変えない。
 */
export function recordApiKeyEntry(apiKeyId: string, client: string, route: ClientUsageRoute, now: Date = new Date()): Promise<void> {
  if (!UUID_RE.test(apiKeyId)) return Promise.resolve();
  let db: ReturnType<typeof getDb>;
  try {
    db = getDb();
  } catch (error) {
    logAndSwallowSafe("api_key_entry.record")(error);
    return Promise.resolve();
  }
  if (!db) return Promise.resolve();
  const day = dayOf(now);
  let pending: PromiseLike<unknown>;
  try {
    // 入口の client は、その日の client_usage_keyed_daily に実際に書かれた名前と揃える（上限で寄せた後の名前）。
    const overflow = clientUsageOverflowLabel(client);
    pending = db.execute(
      sql`INSERT INTO api_key_entry (api_key_id, client, route, first_day)
          SELECT ${apiKeyId}::uuid,
                 CASE WHEN EXISTS (SELECT 1 FROM client_usage_keyed_daily WHERE day = ${day}::date AND client = ${client})
                      THEN ${client} ELSE ${overflow} END,
                 ${route}, ${day}::date
          ON CONFLICT (api_key_id) DO NOTHING`,
    );
  } catch (error) {
    logAndSwallowSafe("api_key_entry.record")(error);
    return Promise.resolve();
  }
  return Promise.resolve(pending)
    .then(() => undefined)
    .catch(logAndSwallowSafe("api_key_entry.record"));
}

/** client_usage_paid_daily に 1 件と額。amount は USDC などの最小単位の整数の文字列。 */
export function upsertPaidClientUsage(
  client: string,
  route: PaidUsageRoute,
  rail: PaidRail,
  amountAtomic: string,
  now: Date = new Date(),
): Promise<void> {
  if (!AMOUNT_RE.test(amountAtomic)) return Promise.resolve();
  let db: ReturnType<typeof getDb>;
  try {
    db = getDb();
  } catch (error) {
    logAndSwallowSafe("client_usage_paid.record")(error);
    return Promise.resolve();
  }
  if (!db) return Promise.resolve();
  const day = dayOf(now);
  const overflow = clientUsageOverflowLabel(client);
  let pending: PromiseLike<unknown>;
  try {
    pending = db.execute(
      sql`INSERT INTO client_usage_paid_daily (day, client, route, rail, count, amount_atomic)
          SELECT ${day}::date,
                 CASE WHEN EXISTS (SELECT 1 FROM client_usage_paid_daily WHERE day = ${day}::date AND client = ${client})
                        OR (SELECT count(DISTINCT client) FROM client_usage_paid_daily
                             WHERE day = ${day}::date AND position('/' in client) > 0 AND client NOT LIKE '%/other') < ${MAX_CLIENTS_PER_DAY}
                      THEN ${client} ELSE ${overflow} END,
                 ${route}, ${rail}, 1, ${amountAtomic}::numeric
          ON CONFLICT (day, client, route, rail) DO UPDATE
            SET count = client_usage_paid_daily.count + 1,
                amount_atomic = client_usage_paid_daily.amount_atomic + EXCLUDED.amount_atomic`,
    );
  } catch (error) {
    logAndSwallowSafe("client_usage_paid.record")(error);
    return Promise.resolve();
  }
  return Promise.resolve(pending)
    .then(() => undefined)
    .catch(logAndSwallowSafe("client_usage_paid.record"));
}

/**
 * 有効な鍵で 200 を返した呼び出しのときだけ、ルートが呼ぶ。apiKeyId は認証で確かめた鍵の内部 id。
 * 応答の後に、鍵つきの日次に 1 件と、鍵の入口（初回だけ）を書く。同期的に返り、例外を外へ出さない。
 */
export function recordKeyedClientUsage(headers: Headers, route: KeyedUsageRoute, apiKeyId: string, clientName?: string): void {
  try {
    if (!UUID_RE.test(apiKeyId)) return;
    const userAgent = headers.get("user-agent");
    // clientName は MCP の道具の呼び出しだけが渡す（鍵なしの MCP と同じ mcpClientUsageLabel の名前）。
    const client = clientName ?? clientUsageLabel(userAgent, isOwnPageRequest(headers));
    const counted = usageRouteFor(userAgent, route);
    const now = new Date();
    runAfterResponse(async () => {
      await upsertKeyedClientUsage(client, counted, now);
      await recordApiKeyEntry(apiKeyId, client, counted, now);
    });
  } catch (error) {
    logAndSwallowSafe("client_usage_keyed.schedule")(error);
  }
}

/**
 * 鍵を読まないルート（resolve）の鍵つきの 200 のときに呼ぶ。鍵の照合は応答の後に 1 回だけ走らせ、有効な鍵のときだけ
 * 数える（でたらめな Bearer で鍵つきの数を増やせない）。`Authorization: Payment …`（MPP の支払い）は鍵ではないので見ない。
 */
export function recordKeyedClientUsageAfterAuth(
  request: Request,
  route: KeyedUsageRoute,
  resolveKeyId: (request: Request) => Promise<string | null>,
  clientName?: string,
): void {
  try {
    const auth = (request.headers.get("authorization") ?? "").trim();
    if (auth === "" || auth.startsWith("Payment ")) return;
    // 応答の後に読むので、ヘッダを写しておく（本文は読まない）。
    const copy = new Request(request.url, { headers: new Headers(request.headers) });
    const userAgent = copy.headers.get("user-agent");
    const client = clientName ?? clientUsageLabel(userAgent, isOwnPageRequest(copy.headers));
    const counted = usageRouteFor(userAgent, route);
    const now = new Date();
    runAfterResponse(async () => {
      let apiKeyId: string | null = null;
      try {
        apiKeyId = await resolveKeyId(copy);
      } catch (error) {
        logAndSwallowSafe("client_usage_keyed.auth")(error);
        return;
      }
      if (!apiKeyId || !UUID_RE.test(apiKeyId)) return;
      await upsertKeyedClientUsage(client, counted, now);
      await recordApiKeyEntry(apiKeyId, client, counted, now);
    });
  } catch (error) {
    logAndSwallowSafe("client_usage_keyed.schedule")(error);
  }
}

/**
 * 鍵で通る口（guard.ts の authenticateApiRequest を通る口）のハンドラを包む（2026-12-14）。応答を返す時点で、
 * 状態が 2xx で、同じ要求を authenticateApiRequest が有効な鍵と照合していたときだけ、鍵つきの日次に 1 件と鍵の入口を足す。
 * 鍵なし・無効な鍵・4xx/5xx・ハンドラの例外は数えない。応答は変えずにそのまま返す。記録の失敗は応答に響かない
 * （recordKeyedClientUsage が例外を握り、書き込みは応答の後）。
 * 既に自分で数えている口（check・decision・resolve・resources の decision）には使わない（二重に数える）。
 */
export function withKeyedUsage<Q extends Request, A extends unknown[], R extends Response>(
  route: KeyedRestUsageRoute,
  handler: (request: Q, ...args: A) => Promise<R>,
): (request: Q, ...args: A) => Promise<R> {
  return async (request: Q, ...args: A): Promise<R> => {
    // 2026-12-16: 月の枠の 80% の通知（guard.applyRateLimit が要求に結んだもの）を、ヘッダと JSON の欄に載せる。
    const res = await withQuotaNoticeBody(request, await handler(request, ...args));
    try {
      if (res.status >= 200 && res.status < 300) {
        const apiKeyId = keyedRequestResult(request);
        if (apiKeyId) recordKeyedClientUsage(request.headers, route, apiKeyId);
      }
    } catch (error) {
      logAndSwallowSafe("client_usage_keyed.wrap")(error);
    }
    return res;
  };
}

/** Payment-Receipt（base64url の JSON）の amount。無い・形が違うときは null。 */
function receiptAmount(res: Response): string | null {
  const raw = res.headers.get("Payment-Receipt");
  if (!raw || raw.length > 4096) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as { amount?: unknown };
    return typeof parsed.amount === "string" && AMOUNT_RE.test(parsed.amount) ? parsed.amount : null;
  } catch {
    return null;
  }
}

/**
 * 有料の口（/api/v1/paid/check・/api/v1/sellers/priority-retest・鍵なしの日次枠の超過分）が返した応答を見て、払われて答えた 200 だけを数える。
 * 決済の経路（受け取り・額・検証）には触れない。読むのは応答の状態と X-Payment-Status・Payment-Receipt だけ。
 * rail は要求のヘッダで決める（PAYMENT-SIGNATURE が x402、Authorization: Payment が MPP）。
 * 額は MPP なら Payment-Receipt の amount、x402 は呼び手が渡す今の価格（検証で合わせた額と同じ）。
 */
export function recordPaidClientUsage(
  headers: Headers,
  route: PaidUsageRoute,
  res: Response,
  priceAtomic: string,
): void {
  try {
    if (res.status !== 200) return;
    if (res.headers.get("X-Payment-Status") !== "settled") return;
    const isMpp = (headers.get("authorization") ?? "").trim().startsWith("Payment ");
    const rail: PaidRail = isMpp ? "mpp" : "x402";
    const amount = (isMpp ? receiptAmount(res) : null) ?? priceAtomic;
    if (!AMOUNT_RE.test(amount)) return;
    const client = clientUsageLabel(headers.get("user-agent"), isOwnPageRequest(headers));
    const now = new Date();
    runAfterResponse(() => upsertPaidClientUsage(client, route, rail, amount, now));
  } catch (error) {
    logAndSwallowSafe("client_usage_paid.schedule")(error);
  }
}
