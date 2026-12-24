// ============================================================
// 台帳 export（/api/v1/observatory/export.csv）の行を、出品（L0 export の endpoint）へ付ける。
//
// 判定（/decision）・/purchases・記録頁は購入の行を endpoint_id で引く（src/lib/decision/seller-facts.ts の
// `WHERE endpoint_id = …`）。計器は `?include=endpoint_id` の CSV だけ列を読む。列が無い
// 古い CSV（CDN に残った写しなど）は resource_key と network から推測する（下記）。
//
// 2026-10-28: 以前は `resource_key|network` の一致だけで付けていた。Base に載っている出品を Stellar・Celo・
// Solana・XRPL などの別のチェーンで買った行（その endpoint の行で、network だけが別）が落ち、判定は
// n_settled=2、台帳は 0 行、という赤が 10/25 から毎回 1 件出た（agent402.tools/api/skill/contact-verify、
// api.vextorium.com/v1/ping、agent402.tools/api/evm-rpc、pay.edge-agents.ai/…）。
//
// 付け方（endpoint_id の列が無いとき）:
//   - その resource_key の endpoint が L0 export に 1 つだけ → その resource_key の行は network を問わず全部その出品の行。
//   - 2 つ以上 → network が 1 つの endpoint の network と一致する行はその endpoint の行。network が空の行
//     （402 の前に止まった no_eligible_accept 等）は今までどおりどこにも付けない（署名していないので数に効かない）。
//     network がどの endpoint とも一致しない行は、export だけでは付け先が決まらない → unplaced（比べずに skip の理由にする）。
//   - 売り手一覧が指す最新の購入（purchase_id）は、同じ resource_key なら必ず含める（今までどおり）。
//
// 付け方（CSV のヘッダに endpoint_id があるとき）:
//   - 台帳全体を endpoint_id だけで引く（resource_key・network で落とさない）。
//   - endpoint_id が空の行は unplaced（同じ resource_key の掲載にだけ効く理由）。
//   - 別の掲載の id が付いた行は rows にも unplaced にも入れない。
//   - 売り手一覧の purchase_id を足す分岐は、endpoint_id が掲載と同じときだけ。
// ============================================================

export type LedgerRow = Record<string, string>;

export function resourceNetworkKey(resourceKey: string, network: string): string {
  return `${resourceKey}|${network}`;
}

/** L0 export の endpoint_id ごとに、同じ resource_key|network の本数を数える。 */
export function buildResourceNetworkEndpointCounts(l0: readonly LedgerRow[]): Map<string, number> {
  const keyCount = new Map<string, number>();
  for (const r of l0) {
    const k = resourceNetworkKey(r.resource_key, r.network);
    keyCount.set(k, (keyCount.get(k) ?? 0) + 1);
  }
  return keyCount;
}

export type ListingLedger = {
  /** その出品の行（判定と同じ集合のつもりの行） */
  rows: LedgerRow[];
  /** 同じ resource_key に endpoint が複数あり、どれの行か export から決まらない行 */
  unplaced: LedgerRow[];
};

export type LedgerIndex = {
  rowsOf(listing: { observatoryId: string; resourceKey: string; network: string }, latestPurchaseId?: string): ListingLedger;
};

function ledgerHasEndpointIdColumn(ledgerColumnNames: readonly string[] | undefined, ledger: readonly LedgerRow[]): boolean {
  if (ledgerColumnNames !== undefined) return ledgerColumnNames.includes("endpoint_id");
  return ledger.some((r) => Object.prototype.hasOwnProperty.call(r, "endpoint_id"));
}

export function buildLedgerIndex(args: {
  l0: readonly LedgerRow[];
  ledger: readonly LedgerRow[];
  /** CSV の 1 行目（列の有無はここだけで決める。データ行の空値で決めない）。 */
  ledgerColumnNames?: readonly string[];
}): LedgerIndex {
  const endpointsByKey = new Map<string, LedgerRow[]>();
  for (const r of args.l0) (endpointsByKey.get(r.resource_key) ?? endpointsByKey.set(r.resource_key, []).get(r.resource_key)!).push(r);
  const rowsByKey = new Map<string, LedgerRow[]>();
  const byPurchase = new Map<string, LedgerRow>();
  for (const r of args.ledger) {
    if (r.purchase_id) byPurchase.set(r.purchase_id, r);
    (rowsByKey.get(r.resource_key) ?? rowsByKey.set(r.resource_key, []).get(r.resource_key)!).push(r);
  }
  const byEndpointId = ledgerHasEndpointIdColumn(args.ledgerColumnNames, args.ledger);
  return {
    rowsOf(listing, latestPurchaseId) {
      const all = rowsByKey.get(listing.resourceKey) ?? [];
      const endpoints = endpointsByKey.get(listing.resourceKey) ?? [];
      let rows: LedgerRow[];
      const unplaced: LedgerRow[] = [];
      if (byEndpointId) {
        rows = [];
        for (const r of all) {
          if (r.endpoint_id === listing.observatoryId) rows.push(r);
          else if (r.endpoint_id === "") unplaced.push(r);
        }
        const latest = latestPurchaseId ? byPurchase.get(latestPurchaseId) : undefined;
        if (
          latest &&
          latest.resource_key === listing.resourceKey &&
          latest.endpoint_id === listing.observatoryId &&
          !rows.includes(latest)
        ) {
          rows.push(latest);
          const i = unplaced.indexOf(latest);
          if (i >= 0) unplaced.splice(i, 1);
        }
        return { rows, unplaced };
      }
      if (endpoints.length <= 1) rows = [...all];
      else {
        const nets = new Map<string, number>();
        for (const e of endpoints) nets.set(e.network, (nets.get(e.network) ?? 0) + 1);
        rows = [];
        for (const r of all) {
          if (r.network === "") continue;
          const n = nets.get(r.network) ?? 0;
          if (n === 0) unplaced.push(r);
          else if (r.network === listing.network) rows.push(r);
        }
      }
      const latest = latestPurchaseId ? byPurchase.get(latestPurchaseId) : undefined;
      if (latest && latest.resource_key === listing.resourceKey && !rows.includes(latest)) {
        rows.push(latest);
        const i = unplaced.indexOf(latest);
        if (i >= 0) unplaced.splice(i, 1);
      }
      return { rows, unplaced };
    },
  };
}