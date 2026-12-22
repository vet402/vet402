// ============================================================
// 記録頁（/observatory/e/[id]）の本体で読んだ値を、同じ要求の判定カードの読みへ渡す（2026-12-22 費用の第2段 P2）。
//
// 本体は出品の行と readRecordSides(db, id) を読む。判定カード（record-page-check.ts → checkSeller → decide →
// seller-facts）は同じ出品の行（getEndpointWithNetwork）と同じ分類（readRecordSidesForEndpoints(db, [id])）を
// もう一度読んでいた。値は同じ文・同じ id の答えなので、本体の値を使い 2 本を省く。
//
// 渡し方は AsyncLocalStorage（要求の中の非同期の鎖だけに見える）。プロセスをまたいで覚えない。
// 判定カードの 60 秒キャッシュ（getRecordCardCheckCached）の取り直しは、この要求の中で始まったものだけがこの値を見る
// （値はこの要求で読んだもの）。それ以外の読み手（/api/v1/check など）には何も無いので、今どおり DB を読む。
// ============================================================
import { AsyncLocalStorage } from "node:async_hooks";
import type { RecordSides } from "@/lib/sellers/board";

export type RecordCardPrefetch = {
  /** 本体が読んだ出品の id（x402_endpoints.id）。 */
  endpointId: string;
  /** 本体の readRecordSides(db, endpointId)。読めなかったときは null（そのときは渡さない）。 */
  sides: RecordSides | null;
};

const storage = new AsyncLocalStorage<RecordCardPrefetch>();

/** fn の中（とそこから始まる非同期の処理）でだけ、prefetch を見えるようにする。 */
export function withRecordCardPrefetch<T>(prefetch: RecordCardPrefetch | null | undefined, fn: () => Promise<T>): Promise<T> {
  return prefetch ? storage.run(prefetch, fn) : fn();
}

/**
 * 読む対象が本体の出品 1 つだけのとき、本体が読んだ分類を返す。それ以外（兄弟の出品も読む・別の出品・渡されていない・
 * 本体で読めなかった）は null（呼び手は今どおり DB を読む）。
 */
export function prefetchedRecordSides(endpointIds: readonly string[]): RecordSides | null {
  const p = storage.getStore();
  if (!p || !p.sides) return null;
  const ids = [...new Set(endpointIds)];
  return ids.length === 1 && ids[0] === p.endpointId ? p.sides : null;
}
