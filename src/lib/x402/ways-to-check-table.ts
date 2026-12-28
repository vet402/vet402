// ============================================================
// /x402/ways-to-check-a-seller の比較の表。確かめ方の種類で比べ、製品名は書かない。
// 入口: WAYS_LEAD、WAYS_TABLE_HEAD、WAYS_TABLE_ROWS、WAYS_TABLE_NOTE。
// 期限の日数は判定の決まり（L1_FRESH_DAYS）から出す。
// ============================================================
import { L1_FRESH_DAYS } from "@/lib/decision/rules";

export const WAYS_LEAD =
  "Before you pay an x402 seller, read two things: the 402 for the terms it asks now, and a record of earlier purchases for what came back after payment. The table compares five kinds of check.";

export const WAYS_TABLE_HEAD = ["Kind of check", "Does it pay the seller?", "What it tells you", "What it leaves open", "Key", "Price", "Last checked"] as const;

/** 種類の説明を確かめ直した日（UTC）。 */
const CHECKED = "2026-12-28";

export const WAYS_TABLE_ROWS: readonly (readonly string[])[] = [
  ["Pay once and read the response", "Yes, with your money", "Whether this call settled and what came back", "You learn it after the money moved, and for this one call", "None. You need a funded wallet", "The seller's price", CHECKED],
  ["Read the 402 yourself", "No", "The price, recipient, network and scheme it asks now", "Whether content comes back after payment", "None", "Free", CHECKED],
  ["Public index of payments", "No", "Which sellers get payments, and how many", "What the buyers got back", "Depends on the index", "Depends on the index", CHECKED],
  ["Scheduled check of listings", "Depends on the service", "Whether a listing answers, and what changed since the last check", "Without a payment, what comes back after one", "Depends on the service", "Depends on the service", CHECKED],
  [
    "Purchase record from vet402",
    "vet402 paid earlier. Your check pays nothing",
    "Whether vet402's own payments settled, what came back, and the terms of the last delivered purchase",
    `Some URLs have no record. A past result is no promise about the next call. After ${L1_FRESH_DAYS} days without a new delivery, a record is too old for an ALLOW`,
    "None within the free range",
    "Free within the free range",
    CHECKED,
  ],
];

export const WAYS_TABLE_NOTE = "The free range of vet402:";
