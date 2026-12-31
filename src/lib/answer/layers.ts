// ============================================================
// 理由コード → 層の状態（D2 設計書 §3.1・M3・2026-12-10）。
//
// 以前は表示面（src/lib/verdict/layers.ts）が理由コードの文字列を並び順に読み、`includes("fail")` で推し量っていた。
//   D13 l1_stale を L1 FAIL と出す（telnyx ae8b3b7c）
//   D14 [l1_delivered, l1_paid_not_delivered] が pass（先に来た pass が勝つ）
//   D15 [l1_stale, l1_latest_failed] が stale に隠れる
// この表は REASON_CODES の全ての行を持つ（tests/answer-layers.test.ts がキー集合の一致を固定する）。層の状態は
// その層のコードのうち一番重いもの。重さは fail > stale > unverified > pass > not_applicable。並び順には頼らない。
// 純関数・DB なし（ブラウザのカードからも読む）。
// ============================================================
import { reasonCodeDocOf } from "@/lib/decision/reason-codes";
import type { Layer, LayerName, Layers, LayerState } from "./types";

/** "by_effect": 効き目が BLOCK（sets_block）なら fail、WARN（caps_at_warn）なら unverified、none なら状態に効かない。 */
type RowState = LayerState | "by_effect" | null;
type Row = { layer: LayerName | null; state: RowState };

const r = (layer: LayerName | null, state: RowState): Row => ({ layer, state });

/** キーは REASON_CODES の code（パターンの行は表示用の形 `l0_unverified_<cause>` など）。 */
export const LAYER_ROWS = {
  l0_pass: r("l0", "pass"),
  l0_fail: r("l0", "fail"),
  l0_unverified: r("l0", "unverified"),
  l0_unverified_single_fail: r("l0", "unverified"),
  l0_unverified_no_recent_probe: r("l0", "unverified"),
  "l0_unverified_<cause>": r("l0", "unverified"),
  l1_delivered: r("l1", "pass"),
  l1_not_attempted: r("l1", "unverified"),
  l1_stale: r("l1", "stale"),
  l1_inconclusive: r("l1", "unverified"),
  l1_never_delivered: r("l1", "fail"),
  l1_paid_not_delivered: r("l1", "fail"),
  l1_latest_failed: r("l1", "fail"),
  l1_empty_2xx_settlement_unknown: r("l1", "unverified"),
  l1_paid_result_unseen: r("l1", "unverified"),
  // 注記（層の状態に効かない）
  l1_not_counted_vet402_side: r("l1", null),
  l1_not_counted_held: r("l1", null),
  l1_not_counted_no_charge: r("l1", null),
  l1_not_counted_unproven: r("l1", null),
  l1_not_counted_unconfirmed: r("l1", null),
  l1_waived_by_operator: r("l1", null),
  seller_refunded_failures: r("l1", null),
  l2_conform: r("l2", "pass"),
  l2_conform_no_required_keys: r("l2", "pass"),
  l2_conform_binary_media: r("l2", "pass"),
  l2_undeclared: r("l2", "not_applicable"),
  l2_not_checked: r("l2", "unverified"),
  l2_mismatch: r("l2", "fail"),
  l2_example_mismatch: r("l2", "fail"),
  l2_mismatch_unexplained: r("l2", "fail"),
  offer_drifting: r("terms", "by_effect"),
  payto_changed_unverified: r("terms", "by_effect"),
  payto_changed_declared: r("terms", null),
  network_not_delivered: r("terms", "by_effect"),
  wash_dominated: r("terms", "by_effect"),
  dialect_mismatch: r("terms", "by_effect"),
  data_thin: r("terms", "by_effect"),
  operator_blacklist: r("terms", "by_effect"),
  pay_to_on_public_sanctions_list: r("terms", "by_effect"),
  // role=payee（買い手の判定）。売り手の層には載せない。
  sybil_high: r(null, null),
  retry_burst: r(null, null),
  "<input>_unavailable": r(null, null),
  thin_history: r(null, null),
  shared_funder: r(null, null),
  new_payer: r(null, null),
  erc8004_registered: r(null, null),
  history_ok: r(null, null),
} as const satisfies Record<string, Row>;

export type LayerRowKey = keyof typeof LAYER_ROWS;

export const LAYER_STATE_WEIGHT: Readonly<Record<LayerState, number>> = {
  fail: 4,
  stale: 3,
  unverified: 2,
  pass: 1,
  not_applicable: 0,
};

export type LayerReasonInput = { code: string; effect?: "sets_block" | "caps_at_warn" | "none" };

export function layerRowOf(code: string): Row | null {
  const doc = reasonCodeDocOf(code);
  if (!doc) return null;
  return (LAYER_ROWS as Record<string, Row>)[doc.code] ?? null;
}

/** 1 つの理由が層に置く状態（効かないなら null）。 */
export function layerStateOfReason(reason: LayerReasonInput): { layer: LayerName; state: LayerState } | null {
  const row = layerRowOf(reason.code);
  if (!row || !row.layer || row.state === null) return null;
  if (row.state !== "by_effect") return { layer: row.layer, state: row.state };
  const effect = reason.effect ?? effectFromDoc(reason.code);
  if (effect === "sets_block") return { layer: row.layer, state: "fail" };
  if (effect === "caps_at_warn") return { layer: row.layer, state: "unverified" };
  return null;
}

function effectFromDoc(code: string): "sets_block" | "caps_at_warn" | "none" {
  const doc = reasonCodeDocOf(code);
  if (!doc) return "none";
  if (doc.effect === "BLOCK") return "sets_block";
  if (doc.effect === "WARN" || doc.effect === "WARN_OR_BLOCK") return "caps_at_warn";
  return "none";
}

/** 理由の並び → 4 つの層。l0Status があれば L0 はそれをそのまま使う（facts.l0.status・今と同じ）。 */
export function layersOf(
  reasons: readonly LayerReasonInput[],
  opts: { l0Status?: string | null; observedAt?: Partial<Record<LayerName, string | null>> } = {},
): Layers {
  const acc: Record<LayerName, { state: LayerState | null; decided_by: string[] }> = {
    l0: { state: null, decided_by: [] },
    l1: { state: null, decided_by: [] },
    l2: { state: null, decided_by: [] },
    terms: { state: null, decided_by: [] },
  };
  for (const reason of reasons) {
    const hit = layerStateOfReason(reason);
    if (!hit) continue;
    const cur = acc[hit.layer];
    if (cur.state === null || LAYER_STATE_WEIGHT[hit.state] > LAYER_STATE_WEIGHT[cur.state]) {
      cur.state = hit.state;
      cur.decided_by = [reason.code];
    } else if (cur.state === hit.state) {
      cur.decided_by.push(reason.code);
    }
  }
  const l0Status = opts.l0Status;
  if (l0Status === "pass" || l0Status === "fail" || l0Status === "unverified") {
    if (acc.l0.state !== l0Status) acc.l0 = { state: l0Status, decided_by: [] };
  }
  const out = {} as Layers;
  for (const name of ["l0", "l1", "l2", "terms"] as const) {
    const a = acc[name];
    // 理由の無い層: L0〜L2 は測れていない（unverified）、条件（terms）は当てはまる指摘が無い（not_applicable）。
    const state: LayerState = a.state ?? (name === "terms" ? "not_applicable" : "unverified");
    const layer: Layer = { state, decided_by: a.decided_by, observed_at: opts.observedAt?.[name] ?? null };
    out[name] = layer;
  }
  return out;
}
