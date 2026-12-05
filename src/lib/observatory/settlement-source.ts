// ============================================================
// その行の tx を名指したのは誰か（2026-09-20・2026-09-19 公開面監査の宿題）。
//
//   seller_claim      売り手が有料応答の決済レシートで名指した tx。
//   vet402_index      売り手は名指していない。vet402 自身の決済索引（settlements）が、払い元・宛先・額・
//                     時刻の窓の一致から見つけて行に貼った tx（recover-late.ts の遅延回収）。
//   vet402_lane_record  vet402 が Keeta 公開レーン試験購入記録（keeta_lane_public_record）、または vet402-solana の公開データの
//                     台帳（delivery_ledger_public_record・2026-12-06）から台帳へ写した tx（自然需要ではない）。
//   circle_gateway    Circle Gateway のバッチ tx（raw_response_meta.circleGateway.batchTx）。
//
// どちらも `settled` になるには同じ照合器（settlement-verifier）を通る——nonce の束縛まで含めて。
// それでも区別して出す: 「売り手が返したレシートを再読した」と「売り手はレシートを返さず、vet402 が
// 自分の索引から決済を見つけた」は別の事実で、後者を前者と同じ顔で出すと、売り手がレシートを返す
// 割合を実際より良く見せる。自社に不利な方向の開示。
//
// 規則は照合器の `lateLinkOf`（settlement-verifier.ts）と同じ: 印は raw_response_meta.lateSettlement、
// 2026-09-19 以降の回収は貼った tx を lateSettlement.txHash に残すので、あればいまの tx_hash と一致する
// ことも要求する。照合器が遅延回収を取り消すと、行は回収前の tx_hash（無し、または売り手の原文）へ戻り、
// lateSettlement の印は rejectedTxHashes を持ったまま残る——その行を vet402_index と名乗らせない。
// 照合器は金に近い経路なので import せず、tests/export-request-body.test.ts が同じ表で両者の一致を固定する。
// ============================================================

export const LANE_PUBLIC_RECORD_MATCHED_BY = ["keeta_lane_public_record", "delivery_ledger_public_record"] as const;

/** SQL の IN 句（LANE_PUBLIC_RECORD_MATCHED_BY と同じ配列から作る。値は定数で、外からの文字列は入らない）。 */
const LANE_PUBLIC_RECORD_MATCHED_BY_SQL = LANE_PUBLIC_RECORD_MATCHED_BY.map((m) => `'${m}'`).join(", ");

export const SETTLEMENT_SOURCES = [
  "seller_claim",
  "vet402_index",
  "vet402_lane_record",
  "circle_gateway",
] as const;
export type SettlementSource = (typeof SETTLEMENT_SOURCES)[number];

function parseLateSettlement(late: unknown): Record<string, unknown> | null {
  let value = late;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

export function lateSettlementIsLanePublicRecord(late: unknown): boolean {
  const obj = parseLateSettlement(late);
  if (!obj) return false;
  const matchedBy = obj.matchedBy;
  return (
    typeof matchedBy === "string" &&
    (LANE_PUBLIC_RECORD_MATCHED_BY as readonly string[]).includes(matchedBy)
  );
}

/**
 * Circle Gateway のバッチ tx（raw_response_meta.circleGateway.batchTx）。
 * 共有のバッチ tx は行の tx_hash に置かない（一意索引が 1 tx を 1 購入に縛る）。
 * 請求が確認できるまで batchTx は空で、この関数は null に落ちる。
 */
export function circleGatewayBatchTx(meta: unknown): string | null {
  let value = meta;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const batch = (value as Record<string, unknown>).batchTx;
  return typeof batch === "string" && batch !== "" ? batch : null;
}

/** tx の無い行は null。Gateway のバッチ tx が行の横にあれば circle_gateway（tx_hash が空でも）。 */
export function settlementSourceOf(row: {
  txHash: string | null | undefined;
  lateSettlement: unknown;
  circleGateway?: unknown;
}): SettlementSource | null {
  if (circleGatewayBatchTx(row.circleGateway)) return "circle_gateway";
  if (typeof row.txHash !== "string" || row.txHash === "") return null;
  if (lateSettlementIsLanePublicRecord(row.lateSettlement)) return "vet402_lane_record";
  const late = parseLateSettlement(row.lateSettlement);
  if (late === null) return "seller_claim";
  const linked = late.txHash;
  if (typeof linked === "string" && linked.toLowerCase() !== row.txHash.toLowerCase()) return "seller_claim";
  return "vet402_index";
}

function assertAlias(fn: string, alias: string): string {
  if (alias !== "" && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(alias)) {
    throw new Error(`${fn}: alias must be a plain identifier, got ${JSON.stringify(alias)}`);
  }
  return alias === "" ? "" : `${alias}.`;
}

/** 「vet402 の索引が貼った tx をいま持っている」（レーン試験購入の写しは含めない）。 */
function lateLinkedSql(p: string): string {
  const late = `${p}raw_response_meta->'lateSettlement'`;
  const laneExclude = `coalesce(${late}->>'matchedBy', '') NOT IN (${LANE_PUBLIC_RECORD_MATCHED_BY_SQL})`;
  return (
    `${p}tx_hash IS NOT NULL AND ${p}tx_hash <> ''` +
    ` AND jsonb_typeof(${late}) = 'object'` +
    ` AND ${laneExclude}` +
    ` AND (jsonb_typeof(${late}->'txHash') IS DISTINCT FROM 'string' OR lower(${late}->>'txHash') = lower(${p}tx_hash))`
  );
}

function lanePublicRecordSql(p: string): string {
  const late = `${p}raw_response_meta->'lateSettlement'`;
  return (
    `${p}tx_hash IS NOT NULL AND ${p}tx_hash <> ''` +
    ` AND jsonb_typeof(${late}) = 'object'` +
    ` AND ${late}->>'matchedBy' IN (${LANE_PUBLIC_RECORD_MATCHED_BY_SQL})`
  );
}

/** `settlementSourceOf` と同じ規則の SQL 式（値の文字列、tx も Gateway のバッチ tx も無い行は NULL）。 */
export function settlementSourceSql(alias = ""): string {
  const p = assertAlias("settlementSourceSql", alias);
  const gw = `${p}raw_response_meta->'circleGateway'`;
  return (
    `CASE WHEN jsonb_typeof(${gw}) = 'object' AND coalesce(${gw}->>'batchTx', '') <> '' THEN 'circle_gateway'` +
    ` WHEN ${p}tx_hash IS NULL OR ${p}tx_hash = '' THEN NULL` +
    ` WHEN ${lanePublicRecordSql(p)} THEN 'vet402_lane_record'` +
    ` WHEN ${lateLinkedSql(p)} THEN 'vet402_index'` +
    ` ELSE 'seller_claim' END`
  );
}

/** settled のうち、tx を vet402 の索引が貼った行（/api/v1/observatory/state の l1.settledLateLinked）。 */
export function settledLateLinkedPredicate(alias = ""): string {
  const p = assertAlias("settledLateLinkedPredicate", alias);
  return `${p}status = 'settled' AND ${lateLinkedSql(p)}`;
}