// ============================================================
// /observatory/e/[id] の DB 読み取りを1リクエストで1回にまとめる（2026-11-29・Vercel/Neon 費用）。
//
// 頁は force-dynamic のまま（CSP nonce）。generateMetadata と本体が同じ id を読むので、
// React の cache() でリクエストの中だけ共有する。リクエストをまたいでは持たない
// （unstable_cache は期限切れの値を返しながら裏で取り直すため、アクセスがまばらな id では
// 前回の訪問時点の判定・購入表が出る。2026-11-29 点検で不合格）。
// ============================================================
import { cache } from "react";
import { getDb } from "@/lib/db/client";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { readEndpointDetailWithLookup, type EndpointDetail } from "@/lib/observatory/reader";
import { endpointHitFromLookupRow, type EndpointRef } from "@/lib/resolve/lookup";
import type { RecordCardPrefetch } from "@/lib/observatory/record-page-prefetch";
import { readHostL1Window, type KysL1Window } from "@/lib/kys/reader";
import { sellerHostOfResourceKey } from "@/lib/sellers/host";
import { readRecordSides } from "@/lib/sellers/reader";
import type { RecordSides } from "@/lib/sellers/board";
import { readRecordPageRetestLabels } from "./record-page-retest-labels";
import { hostMayHaveRetestLabels, type SellerRetestPurchaseLabel } from "./seller-retest-public";

/** 記録頁の印読み。none は host に行が無い／ok は行ごとの印／unavailable は読み失敗（行印は出さない）。 */
export type RecordPageRetestLabels =
  | { state: "none" }
  | { state: "ok"; labels: Map<string, SellerRetestPurchaseLabel> }
  | { state: "unavailable" };

export type RecordPageData = {
  detail: NonNullable<EndpointDetail>;
  sides: RecordSides | null;
  host: string;
  hostL1AllTime: KysL1Window | null;
  retestLabels: RecordPageRetestLabels;
  /**
   * 判定カードの読み（record-page-check.ts）へ渡す、本体で読んだ値（2026-12-22 費用の第2段 P2）。
   * endpointHit は getEndpointWithNetwork(id) と同じ答え、sides は上の sides と同じ値。頁には描かない。
   */
  cardPrefetch: RecordCardPrefetch & { endpointHit: { ref: EndpointRef; network: string | null } };
};

/**
 * 2026-09-29 第4巡: 行ごとの「どちらの側か」（売り手頁と同じ語・src/lib/sellers）。読めなければ null（表は側を書かず、
 * バッジは従来の数え方・頁は index のまま）。
 */
async function readRecordPageSides(id: string): Promise<RecordSides | null> {
  const db = getDb();
  if (!db) return null;
  try {
    return await readRecordSides(db, id);
  } catch {
    return null;
  }
}

export async function readRecordPageData(id: string): Promise<RecordPageData | null> {
  const db = getDb();
  let sides = null as RecordSides | null;
  let hostL1AllTime = null as KysL1Window | null;
  let retestLabels = { state: "none" } as RecordPageRetestLabels;

  const readSides = async () => {
    sides = await readRecordPageSides(id);
  };
  const readHostWindow = async (host: string) => {
    if (!db) return;
    try {
      hostL1AllTime = await readHostL1Window(db, host, null);
    } catch {
      hostL1AllTime = null;
    }
  };
  const readLabels = async (host: string) => {
    if (!hostMayHaveRetestLabels(host)) return;
    if (!db) {
      retestLabels = { state: "unavailable" };
      return;
    }
    try {
      const labels = await readRecordPageRetestLabels(db, id);
      retestLabels = { state: "ok", labels };
    } catch (error) {
      logServerErrorSafe("observatory.record-page-retest-labels", error);
      retestLabels = { state: "unavailable" };
    }
  };
  const read = await readEndpointDetailWithLookup(id, (resourceKey) => {
    const host = sellerHostOfResourceKey(resourceKey);
    return Promise.all([readSides(), readHostWindow(host), readLabels(host)]);
  });
  if (!read) return null;
  const { detail, lookup } = read;

  return {
    detail,
    sides,
    host: sellerHostOfResourceKey(detail.endpoint.resourceKey),
    hostL1AllTime,
    retestLabels,
    cardPrefetch: { endpointId: detail.endpoint.id, sides, endpointHit: endpointHitFromLookupRow(lookup) },
  };
}

/** 同じリクエストの generateMetadata と本体で共有する（React cache はリクエストごとに空になる）。 */
export const getRecordPageDataCached = cache(readRecordPageData);
