// ============================================================
// 鍵ありの支払い前 hook（POST /api/v1/check/presign）の件数を、鍵とチェーンで数える。
// decision_usage_daily（判定 API）とは別。api_usage の課金とは別。
// 応答の後に upsert し、失敗は捨てる。判定の応答は変えない。
// 数えるのは鍵あり presign の新鮮な 200 だけ。recommendation は ALLOW・WARN・BLOCK のみ（判定 API と同じ）。
// not_in_catalog は数えない。チェーンは本文の selected_network か ?network= から取る。判定の答えには使わない。
// ============================================================
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { logAndSwallowSafe } from "@/lib/util/log-safe";
import { usageChainOf } from "@/lib/api/decision-usage";
import { parseListingNetworkQuery } from "@/lib/answer/network-query";
import { UUID_RE } from "@/lib/validation/uuid";

const FRESH_RECOMMENDATIONS = new Set(["ALLOW", "WARN", "BLOCK"]);

/**
 * 呼び手が選んだチェーンだけ。本文の selected_network を ?network= より先に読む。判定には使わない。
 * 本文が空でないのに読めないときだけ ?network= へ進む。
 */
export function hookUsageNetworkForCount(selectedNetwork: unknown, queryNetwork: string | null): string {
  if (typeof selectedNetwork === "string") {
    const trimmed = selectedNetwork.trim();
    if (trimmed !== "") {
      const bodyParsed = parseListingNetworkQuery(trimmed);
      if (bodyParsed.ok) {
        const fromBody = usageChainOf(bodyParsed.pickOpts.network ?? "");
        if (fromBody) return fromBody;
      }
    }
  }
  const networkParsed = parseListingNetworkQuery(queryNetwork);
  if (networkParsed.ok) {
    const fromQuery = usageChainOf(networkParsed.pickOpts.network ?? "");
    if (fromQuery) return fromQuery;
  }
  return "";
}

/** presign の 200 本文から、数えるチェーンを取る。空なら数えない。 */
export function hookUsageChainOf(status: number, body: unknown, network: string | undefined): string {
  if (status !== 200) return "";
  const chain = usageChainOf(network ?? "");
  if (!chain) return "";
  if (typeof body !== "object" || body === null) return "";
  const row = body as { recommendation?: unknown; not_in_catalog?: unknown };
  if (row.recommendation === null || row.recommendation === undefined) return "";
  if (typeof row.recommendation !== "string" || !FRESH_RECOMMENDATIONS.has(row.recommendation)) return "";
  if (row.not_in_catalog === true) return "";
  return chain;
}

async function upsertHookUsage(apiKeyId: string, chain: string, day: string): Promise<void> {
  let db: ReturnType<typeof getDb>;
  try {
    db = getDb();
  } catch (error) {
    logAndSwallowSafe("hook_usage.record")(error);
    return;
  }
  if (!db) return;
  if (!UUID_RE.test(apiKeyId)) return;
  try {
    await db.execute(
      sql`INSERT INTO hook_usage_daily (day, api_key_id, chain, count)
          VALUES (${day}::date, ${apiKeyId}::uuid, ${chain}, 1)
          ON CONFLICT (day, api_key_id, chain) DO UPDATE SET count = hook_usage_daily.count + 1`,
    );
  } catch (error) {
    logAndSwallowSafe("hook_usage.record")(error);
  }
}

/** 鍵ありの presign 200（数える条件を満たす）。応答の後に直接書き込む。失敗しても投げない。 */
export async function persistHookUsage(apiKeyId: string, chain: string, now: Date = new Date()): Promise<void> {
  try {
    const stored = usageChainOf(chain);
    if (!stored) return;
    const day = now.toISOString().slice(0, 10);
    await upsertHookUsage(apiKeyId, stored, day);
  } catch (error) {
    logAndSwallowSafe("hook_usage.record")(error);
  }
}
