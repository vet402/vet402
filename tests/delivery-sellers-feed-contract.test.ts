// sellers.json の公開欄名（外の読み手がいる）。変える前に知らせる。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DELIVERY_FEED_PUBLIC_ROW_KEYS } from "@/lib/delivery/sellers-feed";

const ROOT = join(__dirname, "..");

const PINNED = [
  "url",
  "method",
  "record_url",
  "last_delivered_network_30d",
  "last_delivered_at",
  "last_delivered_at_30d",
  "last_delivered_pay_to_30d",
  "last_delivered_tx_30d",
] as const;

test("DELIVERY_FEED_PUBLIC_ROW_KEYS pins last_delivered_* and url, method, record_url", () => {
  for (const k of PINNED) {
    assert.ok(DELIVERY_FEED_PUBLIC_ROW_KEYS.includes(k), k);
  }
});

test("sellers-feed source reminds external readers before renaming public columns", () => {
  const src = readFileSync(join(ROOT, "src/lib/delivery/sellers-feed.ts"), "utf8");
  assert.match(src, /外の読み手がいる/);
  assert.match(src, /last_delivered_network_30d/);
});