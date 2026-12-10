// クエリ付きの URL を出品に結び付ける規則（src/lib/resolve/lookup.ts pickListingForQueryUrl・2026-12-07）。DB なし。
// DB と route まで通す試験は tests/query-url-binding.pg.test.ts。
import { test } from "node:test";
import assert from "node:assert/strict";
import { pickListingForQueryUrl } from "@/lib/resolve/lookup";
import { resourceId } from "@/lib/ids/canonical";

type Row = {
  observatory_id: string;
  canonical_url: string;
  method: string;
  resource_id: string | null;
  status: string;
  last_seen: string | null;
  first_seen_key: string | null;
  network: string | null;
};
const row = (observatory_id: string, url: string, extra: Partial<Row> = {}): Row => ({
  observatory_id,
  canonical_url: url,
  method: "GET",
  resource_id: resourceId(extra.method ?? "GET", url),
  status: "active",
  last_seen: "2026-12-01",
  first_seen_key: "2026-11-01T00:00:00.000000",
  network: null,
  ...extra,
});
const ADDR = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const pick = (url: string, rows: Row[], method: string | null = null) => pickListingForQueryUrl(url, method, rows)?.observatory_id ?? null;

test("クエリなしで登録された出品に、クエリ付きの問いが結び付く", () => {
  const rows = [row("plain", "https://token-risk.example/v1/risk-lite")];
  assert.equal(pick(`https://token-risk.example/v1/risk-lite?address=${ADDR}`, rows), "plain");
  assert.equal(pick(`https://TOKEN-RISK.example/v1/risk-lite/?address=${ADDR}`, rows), "plain");
  assert.equal(pick(`https://token-risk.example/v1/risk-lite?address=${ADDR}`, rows, "GET"), "plain");
});

test("クエリの無い問いには使わない（完全一致の外れはそのまま外れ）", () => {
  assert.equal(pick("https://token-risk.example/v1/risk-lite", [row("plain", "https://token-risk.example/v1/risk-lite")]), null);
  // 可変のクエリ（sig 等）だけなら正規形にクエリが無い
  assert.equal(pick("https://token-risk.example/v1/risk-lite?sig=abc", [row("plain", "https://token-risk.example/v1/risk-lite")]), null);
});

test("クエリ込みの出品が先。名前の多い（狭い）出品を選ぶ", () => {
  const rows = [row("plain", "https://q.example/api"), row("a", "https://q.example/api?type=a"), row("ab", "https://q.example/api?region=eu&type=a")];
  assert.equal(pick("https://q.example/api?type=a&address=1", rows), "a");
  assert.equal(pick("https://q.example/api?address=1&region=eu&type=a", rows), "ab");
  assert.equal(pick("https://q.example/api?type=c", rows), "plain");
});

test("別の出品のクエリと取り違えない", () => {
  const rows = [row("a", "https://q.example/api?type=a"), row("b", "https://q.example/api?type=b")];
  assert.equal(pick("https://q.example/api?type=a&x=1", rows), "a");
  assert.equal(pick("https://q.example/api?type=b&x=1", rows), "b");
  assert.equal(pick("https://q.example/api?type=c", rows), null);
  assert.equal(pick("https://q.example/api?x=1", rows), null);
  // パスが違えば同じ resource_key でも使わない（大文字小文字はパスでは区別する）
  assert.equal(pick("https://q.example/API?type=a", rows), null);
});

test("method: 名乗ればその method だけ。名乗らなければ GET を POST より先に", () => {
  const rows = [row("post", "https://m.example/x", { method: "POST" }), row("get", "https://m.example/x")];
  assert.equal(pick("https://m.example/x?a=1", rows), "get");
  assert.equal(pick("https://m.example/x?a=1", rows, "POST"), "post");
  assert.equal(pick("https://m.example/x?a=1", [row("put", "https://m.example/x", { method: "PUT" })]), null);
});

test("resource_id の無い行は使わない。同じ狭さなら掲載中・最初に載った順・id 順（同期の時刻では選ばない・2026-12-10 再監査 N5）", () => {
  assert.equal(pick("https://n.example/x?a=1", [row("none", "https://n.example/x", { resource_id: null })]), null);
  const rows = [
    row("later", "https://n.example/x", { first_seen_key: "2026-11-20T00:00:00.000000", last_seen: "2026-12-09" }),
    row("delisted", "https://n.example/x", { status: "delisted", first_seen_key: "2026-10-01T00:00:00.000000", last_seen: "2026-12-06" }),
    row("first", "https://n.example/x", { first_seen_key: "2026-11-01T00:00:00.000000", last_seen: "2026-11-02" }),
  ];
  assert.equal(pick("https://n.example/x?a=1", rows), "first");
  // 並べ替えても、同期の時刻（last_seen）が変わっても同じ行
  assert.equal(pick("https://n.example/x?a=1", [...rows].reverse()), "first");
  assert.equal(pick("https://n.example/x?a=1", rows.map((r) => ({ ...r, last_seen: r.observatory_id === "later" ? "2026-12-31" : "2026-01-01" }))), "first");
  // 最初に載った時刻が同じなら id の小さい方。時刻の無い行は後ろ
  const tie = [
    row("b-id", "https://n.example/x", { first_seen_key: "2026-11-01T00:00:00.000000" }),
    row("a-id", "https://n.example/x", { first_seen_key: "2026-11-01T00:00:00.000000" }),
    row("0-no-first-seen", "https://n.example/x", { first_seen_key: null }),
  ];
  assert.equal(pick("https://n.example/x?a=1", tie), "a-id");
  assert.equal(pick("https://n.example/x?a=1", [...tie].reverse()), "a-id");
});
