// ============================================================
// 判定が読む購入 1 行の形と、raw_response_meta.l2 の読み取り。
// 入口: PurchaseInput、SellerRowView、parseL2Detail。呼び手: decision/seller-facts.ts、decision/l1-window-purchases.ts。
// 注意: seller-facts を import しない（l1-window-purchases との循環を切るため）。
// ============================================================
import type { Bucket, MoneyMoved } from "@/lib/sellers/fix-modes";

/** raw_response_meta.l2 → PurchaseInput（responseHash が無い行は null）。 */
export function parseL2Detail(v: unknown): PurchaseInput["l2Detail"] {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (typeof o.responseHash !== "string") return null;
  const live = o.liveOutputExample;
  const liveOutputExample =
    live && typeof live === "object" && !Array.isArray(live)
      ? { exampleHash: typeof (live as Record<string, unknown>).exampleHash === "string" ? (live as Record<string, unknown>).exampleHash as string : null }
      : null;
  const rawSib = o.catalogSibling;
  const catalogSibling =
    rawSib && typeof rawSib === "object" && !Array.isArray(rawSib)
      ? {
          declarationHash:
            typeof (rawSib as Record<string, unknown>).declarationHash === "string"
              ? ((rawSib as Record<string, unknown>).declarationHash as string)
              : null,
          status: typeof (rawSib as Record<string, unknown>).status === "string" ? ((rawSib as Record<string, unknown>).status as string) : "not_checked",
          reason:
            typeof (rawSib as Record<string, unknown>).reason === "string"
              ? ((rawSib as Record<string, unknown>).reason as string)
              : null,
          missing: Array.isArray((rawSib as Record<string, unknown>).missing)
            ? ((rawSib as Record<string, unknown>).missing as unknown[]).filter((k): k is string => typeof k === "string")
            : [],
        }
      : undefined;
  return {
    missing: Array.isArray(o.missing) ? o.missing.filter((k): k is string => typeof k === "string") : [],
    declarationHash: typeof o.declarationHash === "string" ? o.declarationHash : null,
    responseHash: o.responseHash,
    reason: typeof o.reason === "string" ? o.reason : null,
  ...(liveOutputExample ? { liveOutputExample } : {}),
    ...(o.catalogRequired !== undefined
      ? { catalogRequired: Array.isArray(o.catalogRequired) && o.catalogRequired.every((k): k is string => typeof k === "string") ? o.catalogRequired : null }
      : {}),
    ...(catalogSibling ? { catalogSibling } : {}),
  };
}

export type PurchaseInput = {
  attemptedAt: string;
  status: string;
  latencyMs: number | null;
  httpStatusPaid: number | null;
  payloadNonEmpty: boolean | null;
  l2Schema: string | null;
  txHash: string | null;
  network: string | null;
  /** 購入のときの pay_to（兄弟の network / pay_to 照合に使う）。 */
  payTo?: string | null;
  /** §6.3: l1-runner が raw_response_meta.l2 に残す判定材料（2026-09-02 以降の行だけ持つ）。 */
  l2Detail?: {
    missing: string[];
    declarationHash: string | null;
    responseHash: string;
    reason?: string | null;
    liveOutputExample?: { exampleHash: string | null } | null;
    /** 2026-12-30: 購入の時の目録の必須の印。記録の無い行は undefined、読み切れない形は null。 */
    catalogRequired?: string[] | null;
    catalogSibling?: {
      declarationHash: string | null;
      status: string;
      reason?: string | null;
      missing: string[];
    } | null;
  } | null;
  /**
   * 2026-12-30.1: 購入の時の 402 の出力の schema の節と見本（L2 = mismatch の行だけ読む）。
   * 欠けたキーに必須の印があるかを見る材料（missingKeysOnlyInExample）。公開面には出さない。
   */
  live402Output?: { outputNode: unknown; example: unknown } | null;
  /**
   * 2026-09-29: 支払い付き応答の本文の先頭 500 文字（raw_response_meta.bodyHead）。L2 = mismatch の行だけ読む。
   * 印の無い古い mismatch を読み直す材料（legacyL2SchemaOf）。公開面には出さない。
   */
  bodyHead?: string | null;
  /**
   * 2026-09-29: 帰属の判定（classifyRow）が読む raw_response_meta の部分だけ（requestBody の有無・requestQuery の値）。
   * 無ければ null（記録なし）。
   */
  requestMeta?: Record<string, unknown> | null;
  /**
   * 2026-09-29 第2巡: 署名した額と支払ったウォレット（x402_l1_purchases.amount_units / payer）。帰属の (c)
   * （署名時点の残高・payer-balance-history.ts）に使う。残高が価格未満だったと示せる行は vet402 の側として除く。
   */
  amountUnits?: string | null;
  payer?: string | null;
  /**
   * 2026-09-29.2（独立レビュー）: tx の付いた settle_failed の支払いが確かめられたか。決済の索引（settlements）に
   * その tx が在る、または照合で settlement_verified = true になった行だけ true。売り手が success:false と一緒に
   * 返しただけの tx は false／null（支払い済みに数えない）。
   */
  settlementConfirmed?: boolean | null;
  /**
   * 2026-09-29 監査 7 周目: 同じ行の分類（fix-modes.ts classifySellerRow の結果・/sellers と記録頁が読むのと同じ 1 本
   * readRecordSides から）。判定はこれだけを読んで「届いたか」「お金が動いたか」「誰の側か」を決める。読めなければ
   * rowViewOf が同じ関数を行の事実だけで当てる（売り手の側は確定しない＝L1 で BLOCK にならない）。
   */
  sellerView?: SellerRowView | null;
  /** 2026-09-29 監査 7 周目: 署名した EIP-3009 の nonce（遅延回収の待ちの判定・fallback 用）。 */
  authNonce?: string | null;
  /** 2026-09-29.3: 支払い付き応答の Content-Type（raw_response_meta.contentType・60 文字まで）。L2 の evidence に使う。 */
  contentType?: string | null;
  /**
   * 2026-12-08: 202 の後に結果の URL を支払いなしの GET で取り、届いたと確かめた（raw_response_meta.asyncResult.delivered）。
   * delivery.ts isDelivered がこれを読む。true の行は届いた行で、l1_paid_result_unseen に入らない。
   */
  asyncResultDelivered?: boolean | null;
  /**
   * 2026-12-16: 判定が読む、同じ resource_id で pay_to・network が同じ兄弟行の購入（loadSellerFacts の
   * includeSiblingPurchases）。L1 の試行・署名・配達には数えるが、L2 の材料にはしない（兄弟の l2_schema は兄弟自身の
   * 宣言で測ったもの。買い直しの行には宣言が無い）。省略・false はこの出品自身の行。
   */
  siblingListing?: boolean;
  /**
   * 2026-12-21: 宣言した例のクエリの売り手測り直し。siblingListing でも失敗を残す（良い結果だけにしない）。
   * 同じ resource_id の兄弟では立てない。
   */
  exampleQuerySibling?: boolean;
  /** 2026-12-16: 兄弟行の購入のときだけ、その行の id（根拠の URL を兄弟の購入の頁へ向けるため）。 */
  endpointId?: string;
  /** 2026-12-24.3: raw_response_meta.answerCheck（L2 バイナリ読み直し）。公開面には出さない。 */
  answerCheck?: unknown;
};

/** 1 行の分類の要点（fix-modes.ts classifySellerRow の結果・board.ts の ShownRow から）。 */
export type SellerRowView = { bucket: Bucket; modeKey: string | null; held: string | null; money: MoneyMoved; delivered: boolean };
