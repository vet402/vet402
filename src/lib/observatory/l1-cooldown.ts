// ============================================================
// 冷却（続けて決済に至らない出品を、しばらく買わない）の判定（2027-01-02）。判定はこのファイルの 1 か所だけに置く。
//
// 有料の試行の新しい NON_SETTLING_COOLDOWN_STREAK 件が全部、決済に至らず、その一番新しい試行が
// NON_SETTLING_COOLDOWN_DAYS 日以内なら冷却中。1〜2 回の失敗では外さない（正直な売り手も一時的に落ちる）。
// 期限が過ぎれば候補へ戻る。戻って買った 1 回もまた決済に至らなければ、そこからもう一度同じ日数だけ外れる。
// 外れている間も無料の L0 の観測は続く。
//
// l1-runner.ts（候補 SQL）と /sellers の「次に買う目安」（src/lib/sellers/reader.ts・next-buy.ts）はどちらもここを
// import する。/sellers は l1-runner を import できない（tests/sellers-no-payment-imports.test.ts）ので、
// このファイルに支払いの依存（viem・payer・l1-runner）を足さない。
// ============================================================
import { sql, type SQL } from "drizzle-orm";
import { publicPurchaseVisible } from "./blind";

export const NON_SETTLING_COOLDOWN_STREAK = 3;
export const NON_SETTLING_COOLDOWN_DAYS = 30;

/**
 * 冷却が数える status。このうち settled / settle_claimed が 1 つでもあれば冷却しない。
 * request_error は、予約の後で記帳の前に落ちた行の行き先でもある（2026-09-04 監査 P1-2）ので数える。
 */
export const COOLDOWN_STATUSES = [
  "settled",
  "settle_claimed",
  "settle_claim_refuted",
  "settle_claimed_unverifiable",
  "delivered_no_receipt",
  "settle_failed",
  "request_error",
] as const;

/**
 * 冷却中の出品なら、冷却が数える一番新しい試行の時刻（timestamptz）。冷却中でなければ NULL。括弧つきのスカラー副問い合わせ。
 * publicOnly は公開の読み手が渡す（まだ公開しない購入の行を数えない）。
 */
export function cooldownNewestSql(endpointId: SQL, opts: { publicOnly: boolean }): SQL {
  const visible = opts.publicOnly ? sql`AND ${sql.raw(publicPurchaseVisible("cdp"))}` : sql``;
  return sql`(
        SELECT max(cd.attempted_at)
        FROM (
          SELECT cdp.status, cdp.attempted_at
          FROM x402_l1_purchases cdp
          -- blind-allow: buyer selection counts every attempt; the public reader passes publicOnly and adds publicPurchaseVisible
          WHERE cdp.endpoint_id = ${endpointId}
            AND cdp.status IN (${sql.join(COOLDOWN_STATUSES.map((s) => sql`${s}`), sql`, `)}) ${visible}
          ORDER BY cdp.attempted_at DESC, cdp.id DESC
          LIMIT ${NON_SETTLING_COOLDOWN_STREAK}
        ) cd
        HAVING count(*) = ${NON_SETTLING_COOLDOWN_STREAK}
           AND count(*) FILTER (WHERE cd.status IN ('settled', 'settle_claimed')) = 0
           AND max(cd.attempted_at) > now() - make_interval(days => ${NON_SETTLING_COOLDOWN_DAYS}::int)
      )`;
}
