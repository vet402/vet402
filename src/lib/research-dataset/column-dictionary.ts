// ============================================================
// DataDictionaryColumn、DATA_DICTIONARY_SCHEMA、buildExportColumnDictionary、dictionaryColumnNames を export する。
// 入口: DataDictionaryColumn、DATA_DICTIONARY_SCHEMA、buildExportColumnDictionary、dictionaryColumnNames。
// ============================================================
import { EXPORT_CSV_COLUMNS } from "@/lib/observatory/export-columns";
import { LEDGER_FREEZE_DELIVERY_COLUMNS } from "@/lib/observatory/ledger-export";

export type DataDictionaryColumn = {
  name: (typeof EXPORT_CSV_COLUMNS)[number] | (typeof LEDGER_FREEZE_DELIVERY_COLUMNS)[number];
  meaning: string;
  unit: string | null;
};

const COLUMN_META: Record<(typeof EXPORT_CSV_COLUMNS)[number], { meaning: string; unit: string | null }> = {
  attempted_at: {
    meaning: "Attempt time in UTC, as YYYY-MM-DDTHH:MM:SSZ.",
    unit: null,
  },
  resource_key: {
    meaning: "The resource the attempt targeted. Left empty in withheld rows when the seller had no delivery in the bundled month.",
    unit: null,
  },
  network: {
    meaning: "CAIP-2 network. Blank when the attempt stopped before signing.",
    unit: null,
  },
  status: {
    meaning: "Ledger status of the attempt.",
    unit: null,
  },
  amount_units: {
    meaning: "Price the seller 402 asked for, in 6-decimal ledger units.",
    unit: "micro-usdc",
  },
  spent_units: {
    meaning:
      "6-decimal ledger units signed for on the attempt (the amount put at stake), not units shown to have moved. A settle_failed row with no tx_hash still carries the price here.",
    unit: "micro-usdc",
  },
  tx_hash: {
    meaning: "Transaction hash when one is known.",
    unit: null,
  },
  http_status_paid: {
    meaning: "HTTP status of the paid response.",
    unit: null,
  },
  latency_ms: {
    meaning: "Latency in milliseconds.",
    unit: "milliseconds",
  },
  l2_schema: {
    meaning: "L2 reading recorded at the time. This column keeps that recorded value.",
    unit: null,
  },
  held_reason: {
    meaning:
      "Why the row is held rather than counted against the seller. Values are settled_4xx, unsettled_4xx, or payer_unfunded. Blank when the row is counted.",
    unit: null,
  },
  request_body: {
    meaning:
      "What the paid request carried. declared means the body the seller 402 declares was sent unedited. empty means {}. operator_example means an example body from the operator listing. pay_skills_example means an example body from the pay.sh catalog listing. none means the request was formed with no body. Blank means the row holds no record.",
    unit: null,
  },
  request_body_sha256: {
    meaning: "Lowercase hex SHA-256 of the exact bytes sent on declared rows from 2026-09-20 12:07 UTC and on operator_example and pay_skills_example rows. The body itself is not published.",
    unit: null,
  },
  settlement_source: {
    meaning:
      "Who named tx_hash. seller_claim means the paid response carried a settlement receipt. vet402_index means the settlements index found the transfer after no receipt came back. vet402_lane_record means vet402 copied the row from its Keeta lane test-purchase record (repeat remeasurement, not organic demand); the seller did not name tx_hash in a settlement receipt. circle_gateway means a Circle Gateway batch transaction stored beside the row. Blank when the row has no tx_hash and no Circle Gateway batch transaction.",
    unit: null,
  },
  request_query: {
    meaning:
      "Which URL the paid request used. declared, empty, refused, or blank when the row holds no record. Blank is not empty.",
    unit: null,
  },
  request_query_sha256: {
    meaning: "Lowercase hex SHA-256 of the appended form-urlencoded pairs on declared rows. The query string itself is not published.",
    unit: null,
  },
  confirmed_units: {
    meaning:
      "Units re-read on-chain as transferred. Equal to spent_units on settled rows and 0 on every other row, including settle_claimed rows awaiting re-read. 0 means no transfer has been confirmed.",
    unit: "micro-usdc",
  },
  purchase_id: {
    meaning: "The purchase id (a UUID). It is the subject_id of that purchase in /api/v1/observatory/corrections.",
    unit: null,
  },
  l2_reading: {
    meaning:
      "l2_schema read again with today's rules. The record page and the decision use this value. l2_schema keeps the value recorded at the time.",
    unit: null,
  },
  response_sha256: {
    meaning:
      "Lowercase hex SHA-256 of the paid response body bytes vet402 read. The body itself is not published. Blank when the row holds no record.",
    unit: null,
  },
  response_bytes: {
    meaning:
      "Byte length of the paid response body vet402 read. 0 means an empty body was read. Blank when the row holds no record.",
    unit: "bytes",
  },
  endpoint_id: {
    meaning:
      "Listing id for the purchase (a UUID). Same value as /observatory/e/<id> and the endpoint the decision reads. Carries no payer, payee or amount.",
    unit: null,
  },
};

/** 2026-11-30 以降の凍結が末尾に持つ配達の 3 列（delivery.csv の同名の列と同じ値）。 */
const DELIVERY_COLUMN_META: Record<(typeof LEDGER_FREEZE_DELIVERY_COLUMNS)[number], { meaning: string; unit: string | null }> = {
  delivery: {
    meaning:
      "delivered, no_body_observed or not_established, the same value as the delivery column of /api/v1/observatory/delivery.csv when the month was frozen. Blank on rows that are not settled.",
    unit: null,
  },
  delivery_reason: {
    meaning:
      "Why a settled row is not delivered, the same value as delivery_reason in /api/v1/observatory/delivery.csv when the month was frozen. Blank on delivered rows and on rows that are not settled.",
    unit: null,
  },
  payload_non_empty: {
    meaning:
      "true or false, whether the paid response body had content, as in /api/v1/observatory/delivery.csv when the month was frozen. Blank when there is no record or the row is not settled.",
    unit: null,
  },
};

export const DATA_DICTIONARY_SCHEMA = "vet402.data-dictionary/1" as const;

export function buildExportColumnDictionary(opts?: { withDelivery?: boolean }): {
  schema: typeof DATA_DICTIONARY_SCHEMA;
  columns: DataDictionaryColumn[];
} {
  const columns: DataDictionaryColumn[] = [];
  for (const name of EXPORT_CSV_COLUMNS) {
    const meta = COLUMN_META[name];
    if (!meta) throw new Error(`missing dictionary entry for ${name}`);
    columns.push({ name, meaning: meta.meaning, unit: meta.unit });
  }
  if (opts?.withDelivery === true) {
    for (const name of LEDGER_FREEZE_DELIVERY_COLUMNS) {
      const meta = DELIVERY_COLUMN_META[name];
      columns.push({ name, meaning: meta.meaning, unit: meta.unit });
    }
  }
  return { schema: DATA_DICTIONARY_SCHEMA, columns };
}

export function dictionaryColumnNames(dictionary: { columns: readonly { name: string }[] }): string[] {
  return dictionary.columns.map((c) => c.name);
}