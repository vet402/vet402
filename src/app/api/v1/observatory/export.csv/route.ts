import { NextRequest, NextResponse } from "next/server";
import { apiJsonRedirect } from "@/lib/api/api-redirect";
import { getClientIp } from "@/lib/api/client-ip";
import { consumeIpRateLimit, ipRateLimitHeaders, sharedCacheRateLimitHeaders } from "@/lib/api/ip-rate-limit";
import { getDb } from "@/lib/db/client";
import { EXPORT_CSV_COLUMN_NOTES, EXPORT_CSV_COLUMNS } from "@/lib/observatory/export-columns";
import {
  EXPORT_CSV_INCLUDE_ALLOWED,
  EXPORT_CSV_INCLUDE_ASYNC_RESULT,
  EXPORT_CSV_INCLUDE_ENDPOINT_ID,
  EXPORT_CSV_INCLUDE_ERC8004_AGENT,
  EXPORT_CSV_QUERY_ALLOWED,
  ledgerExportCsvShape,
} from "@/lib/observatory/export-csv-ledger-shape";
import { readLedgerExportRows } from "@/lib/observatory/ledger-export";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { csvCell } from "@/lib/util/csv-write";
import { acquireExportSlot, exportBusyResponse, rejectUnknownQuery } from "@/lib/api/export-guard";
import { withNoindex } from "@/lib/api/public-read-robots";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

/**
 * GET /api/v1/observatory/export.csv?days=90 — 購入台帳のCSVエクスポート
 * （Phase 4.2 の v0: 監査証跡の持ち出し可能な形）。
 *
 * 中身は各エンドポイントページ・purchases API と同じ事実の別シリアライズ
 * ——新しい主張はこのルートからは生まれない。行は attempted_at 昇順の
 * 全paid-attempt系列（budget_denied / halted / request_error は我々側の都合なので
 * 含めない: 台帳の対外的な意味は「売り手に何が起きたか」）。
 * days は 1..366 に飽和・行数は 50,000 で打ち切り（打ち切り時はヘッダで明示）。
 *
 * 2026-09-17（Issue #29）: 末尾に `held_reason` を 1 列足した。その行を売り手の不履行として
 * 数えない理由（settled_4xx / unsettled_4xx / payer_unfunded、数える行は空）で、
 * 規則は delivery.ts の heldReasonSql。既存の 10 列の名前・順序・値は変えていない。
 *
 * 2026-09-20: 末尾にさらに 3 列（列の正典は export-columns.ts）。既存の 11 列は変えていない。
 *   request_body        有料の要求の本文: declared（売り手の 402 が宣言した本文）/ empty（`{}`）/
 *                        none（POST 以外）/ 空（記録なし——2026-09-17 より前の行、2026-09-20 12:07 UTC より前の
 *                        POST 以外の行、有料の要求を出していない行）。空を empty に倒さない。
 *                        （2026-11-22 から operator_example、2026-11-24 から pay_skills_example も。request-body.ts）
 *   request_body_sha256  declared の行の、送ったバイト列の SHA-256（2026-09-20 12:07:36 UTC 以降の行だけ。
 *                        本番では同日 00:00:07〜06:02:31 UTC の declared 30 行に hash が無い）。
 *                        operator_example・pay_skills_example の行は全件に hash がある。
 *                        **本文そのものは出さない**——売り手の書いた文字列を再配布しない。理由は request-body.ts。
 *   settlement_source    tx_hash を名指したのが売り手のレシートか（seller_claim）、vet402 の決済索引が
 *                        貼ったものか（vet402_index・遅延回収）、レーン試験購入の写しか（vet402_lane_record）。
 *                        tx の無い行は空。規則は settlement-source.ts。
 *
 * 2026-09-21: さらに末尾に 2 列（本文の 2 列と同じ形）。既存の 14 列は変えていない。
 *   request_query         有料の要求の URL: declared（売り手の 402 が宣言した queryParams を足した）/
 *                        empty（売り手が宣言していない）/ refused（宣言は在ったが我々の規則で使わなかった）/
 *                        空（記録なし——許可リストに無い network の行・Tempo の行・有料の要求を出していない行・
 *                        2026-09-20 より前の行）。**空をこの 4 つに分ける材料は列に無い。**
 *   request_query_sha256  declared の行の、足した対だけの form-urlencoded 文字列の SHA-256。
 *                        **クエリ文字列そのものは出さない**。規則は request-query.ts。
 *
 * 2026-09-29: さらに末尾に 1 列（敵対的監査 4 周目）。既存の 16 列は変えていない。
 *   confirmed_units       vet402 がチェーン上で確かめた送金額。settled の行は spent_units、他は 0。
 *                        spent_units は署名した額（賭けた額）であって動いた額ではない、を列で分ける。
 *
 * 2026-09-29（監査 5 周目・データ記者）: さらに末尾に 1 列。既存の 17 列は変えていない。
 *   purchase_id           購入の id（UUID）。訂正ログ（/api/v1/observatory/corrections）の subject_id と結ぶ鍵。
 *
 * 2026-11-17（段階 B）: `?include=` で任意の末尾列を足せる（export-csv-ledger-shape.ts）。既定の 19 列は変えない。
 *
 * 2026-12-08: `?include=async_result` で末尾に 2 列（result_unseen・async_result。async-result-public.ts）。既定の 21 列は変えない。
 * 2026-12-25: `?include=endpoint_id` で末尾に 1 列（購入の listing id）。既定の 21 列は変えない。
 *   result_unseen  settled の行で、vet402 が結果を見届けていない（202 か HTTP の答えなし・取りに行って届いた 202 を除く）なら true。
 *   async_result   settled の 202 の行で、結果を後で取りに行った結果（delivered / pending / … / not_followed）。他の行は空。
 *
 * 2026-11-24（F3）: さらに末尾に 2 列。既存の 19 列は変えていない。
 *   response_sha256  支払い付き応答として読んだバイト列の SHA-256（小文字 hex 64）。
 *   response_bytes     そのバイト数。空本文は 0。本文を最後まで読めた行だけ hash あり。
 *
 * 2026-09-29（監査 6 周目）: クエリは `days` と任意の `include`（知らない名前・重複は 400——`?cb=<乱数>` で CDN を迂回させない）。
 * days は 10 進の整数だけ（`90.5`・`1e2` は 400）。1..366 の外と先頭の 0 は正規の値へ 308 で送る（キャッシュのキーを
 * 正規の 366 通り＋無指定に絞る）。DB を読むのは export 全体で同時に 1 本（export-guard.ts）。セルは csv-write.ts の
 * csvCell（`=` `+` `-` `@`・タブ・CR で始まる値に `'` を付ける）。
 */

const RL_LIMIT = 6;
const RL_WINDOW_MS = 60_000;
const MAX_ROWS = 50_000;

const CSV_COLUMNS = EXPORT_CSV_COLUMNS;
// contract-1110: 既定応答は const lines = [CSV_COLUMNS.join(",")] と CSV_COLUMNS.map((c) => csvCell(out[c])).join(",")

// 2026-09-02 監査: 静的化された route handler が prerender から古い判定を返すのを防ぐ（09c1fa0 と同じ欠陥）。
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const ip = getClientIp(request) ?? "unknown";
  const limited = await consumeIpRateLimit(`observatory-export:${ip}`, RL_LIMIT, RL_WINDOW_MS);
  const perCaller = withNoindex(ipRateLimitHeaders(limited));
  // 2026-11-02（監査 L7）: CDN が配る 200 に呼び手ごとの残数を載せない。
  const shared = withNoindex(sharedCacheRateLimitHeaders(limited));
  if (!limited.allowed) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: perCaller });
  }

  const badQuery = rejectUnknownQuery(request.nextUrl.searchParams, EXPORT_CSV_QUERY_ALLOWED, perCaller, {
    path: "/api/v1/observatory/export.csv",
    accepts: (q) =>
      (!q.has("include") || (EXPORT_CSV_INCLUDE_ALLOWED as readonly string[]).includes(q.get("include")!)) &&
      (!q.has("days") || /^[0-9]{1,9}$/.test(q.get("days")!)),
  });
  if (badQuery) return badQuery;
  const includeParam = request.nextUrl.searchParams.get("include");
  if (includeParam !== null && !(EXPORT_CSV_INCLUDE_ALLOWED as readonly string[]).includes(includeParam)) {
    return NextResponse.json(
      { error: "invalid_include", allowed: [...EXPORT_CSV_INCLUDE_ALLOWED] },
      { status: 400, headers: perCaller },
    );
  }
  const daysParam = request.nextUrl.searchParams.get("days");
  if (daysParam !== null && !/^[0-9]{1,9}$/.test(daysParam)) {
    return NextResponse.json({ error: "invalid_days" }, { status: 400, headers: perCaller });
  }
  const days = daysParam === null ? 90 : Math.min(Math.max(Number(daysParam), 1), 366);
  if (daysParam !== null && daysParam !== String(days)) {
    const canonical = new URL(request.nextUrl.toString());
    const qs = new URLSearchParams({ days: String(days) });
    if (includeParam !== null) qs.set("include", includeParam);
    canonical.search = `?${qs.toString()}`;
    return apiJsonRedirect(canonical, 308, perCaller);
  }

  const includeAsyncResult = includeParam === EXPORT_CSV_INCLUDE_ASYNC_RESULT;
  const includeEndpointId = includeParam === EXPORT_CSV_INCLUDE_ENDPOINT_ID;
  const { columns: emitColumns } = ledgerExportCsvShape(
    includeParam === EXPORT_CSV_INCLUDE_ERC8004_AGENT,
    includeAsyncResult,
    includeEndpointId,
  );

  const db = getDb();
  if (!db) {
    return NextResponse.json({ error: "observatory_unavailable" }, { status: 503, headers: perCaller });
  }

  const slot = await acquireExportSlot();
  if (!slot.ok) return exportBusyResponse(slot, perCaller);
  try {
    const { rows: emit, truncated } = await readLedgerExportRows(
      db,
      { kind: "rolling_days", days },
      {
        limit: MAX_ROWS + 1,
        includeErc8004Agent: includeParam === EXPORT_CSV_INCLUDE_ERC8004_AGENT,
        includeAsyncResult,
        includeEndpointId,
      },
    );

    const lines = [emitColumns.join(",")];
    for (const r of emit) {
      lines.push(emitColumns.map((c) => csvCell(r[c])).join(","));
    }
    return new NextResponse(lines.join("\n") + "\n", {
      headers: {
        ...shared,
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="vet402-l1-ledger-${days}d.csv"`,
        "x-vet402-truncated": truncated ? "true" : "false",
        // CSVはコメント行を持てないので、ライセンス・取得日・出典は
        // ヘッダで運ぶ。ファイルだけ手元に残った人が出所を失わないための最低限。
        "x-vet402-license": "CC-BY-4.0",
        "x-vet402-retrieved-at": new Date().toISOString(),
        "x-vet402-rows": String(emit.length),
        "x-vet402-window-days": String(days),
        // 2026-09-29 敵対的監査 4 周目: spent_units は署名額で、tx の無い行にも入る。取り違えない説明をヘッダで運ぶ。
        "x-vet402-column-notes": EXPORT_CSV_COLUMN_NOTES,
        Link:
          '<https://creativecommons.org/licenses/by/4.0/>; rel="license", ' +
          '<https://vet402.com/observatory/methodology>; rel="describedby"',
        "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=7200",
      },
    });
  } catch (error) {
    logServerErrorSafe("observatory_export", error);
    return NextResponse.json({ error: "observatory_unavailable" }, { status: 503, headers: perCaller });
  } finally {
    await slot.release();
  }
}
const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
