// ERC-8004 の結果未確認（202・HTTP なし）の切り替え（R3-2・境目 2026-W50）の試験に使う行。
// 期待のハッシュは origin/main 441a3ac8（切り替え前）のコードで同じ行から出した値（tests/erc8004-result-unseen.test.ts）。
import type { PurchaseFeedbackRow } from "@/lib/observatory/erc8004-feedback";

const BASE: PurchaseFeedbackRow = {
  id: "00000000-0000-4000-8000-000000000000",
  attempted_at: "2026-11-10T12:00:00.000Z",
  resource_key: "api.example.com/v1/x",
  network: "eip155:8453",
  status: "settled",
  amount_units: "1000",
  spent_units: "1000",
  tx_hash: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  http_status_paid: 200,
  latency_ms: 120,
  l2_schema: null,
  l2_detail: null,
  l2_body_head: null,
  l2_content_type: null,
  pay_to: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  payer: "0xcccccccccccccccccccccccccccccccccccccccc",
  payload_non_empty: true,
  erc8004_agent: "eip155:8453:94639",
  erc8004_match_kind: "agent_wallet",
};

/** 1 週ぶん: 届いた 2・5xx 1・202 1・HTTP なし 1・保留の 4xx 1・未決済 1。day は週の月曜からの日数。 */
export function weekRows(mondayIso: string, idPrefix: string): PurchaseFeedbackRow[] {
  const at = (h: number) => new Date(Date.parse(mondayIso) + h * 3_600_000).toISOString();
  const tx = (c: string) => "0x" + c.repeat(64);
  const id = (n: number) => `${idPrefix}-0000-4000-8000-00000000000${n}`;
  return [
    { ...BASE, id: id(1), attempted_at: at(10), tx_hash: tx("1"), http_status_paid: 200 },
    { ...BASE, id: id(2), attempted_at: at(20), tx_hash: tx("2"), http_status_paid: 503, payload_non_empty: false },
    { ...BASE, id: id(3), attempted_at: at(30), tx_hash: tx("3"), http_status_paid: 202 },
    { ...BASE, id: id(4), attempted_at: at(40), tx_hash: tx("4"), http_status_paid: null, payload_non_empty: null, latency_ms: null },
    { ...BASE, id: id(5), attempted_at: at(50), tx_hash: tx("5"), http_status_paid: 404 },
    { ...BASE, id: id(6), attempted_at: at(60), tx_hash: tx("6"), http_status_paid: 200 },
    { ...BASE, id: id(7), attempted_at: at(70), status: "failed", tx_hash: null, http_status_paid: null, payload_non_empty: null },
  ];
}

export const WEEKS = {
  "2026-W46": { monday: "2026-11-09T00:00:00.000Z", sunday: "2026-11-16T00:00:00.000Z", prefix: "46464646" },
  "2026-W49": { monday: "2026-11-30T00:00:00.000Z", sunday: "2026-12-07T00:00:00.000Z", prefix: "49494949" },
  "2026-W50": { monday: "2026-12-07T00:00:00.000Z", sunday: "2026-12-14T00:00:00.000Z", prefix: "50505050" },
  "2026-W51": { monday: "2026-12-14T00:00:00.000Z", sunday: "2026-12-21T00:00:00.000Z", prefix: "51515151" },
} as const;
