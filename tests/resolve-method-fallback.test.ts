// ============================================================
// 2026-12-16: /resolve?method=X で X の行が無く、同じ正規化 URL に別の method の行があるときの選び方（純関数）。
// DB を使う通し試験は tests/resolve-method-fallback.pg.test.ts。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { pickMethodFallbackRow } from "@/lib/resolve/lookup";
import { resourceId } from "@/lib/ids/canonical";

const URL_ = "https://agents.seller.example/api/pay/x402";
type Row = { observatory_id: string; status: string; first_seen_key: string | null; method: string; resource_id: string | null; network: string | null };
const row = (id: string, method: string, status: string, first: string | null, url = URL_): Row => ({
  observatory_id: id,
  status,
  first_seen_key: first,
  method,
  resource_id: resourceId(method, url),
  network: "eip155:8453",
});

test("問いの method の行は候補にしない・別の method の行を返す", () => {
  const rows = [row("a", "POST", "active", "2026-01-01T00:00:00.000000"), row("b", "GET", "active", "2026-01-02T00:00:00.000000")];
  assert.equal(pickMethodFallbackRow(rows, URL_, "post")?.observatory_id, "b");
});

test("掲載中 → 最初に載った時刻（古い方）→ id の順で method を決める", () => {
  const rows = [
    row("d", "DELETE", "delisted", "2025-01-01T00:00:00.000000"),
    row("g", "GET", "active", "2026-01-03T00:00:00.000000"),
    row("p", "PUT", "active", "2026-01-02T00:00:00.000000"),
  ];
  assert.equal(pickMethodFallbackRow(rows, URL_, "POST")?.method, "PUT");
  assert.equal(pickMethodFallbackRow(rows.slice(0, 1), URL_, "POST")?.method, "DELETE", "掲載中が無ければ取り下げ済みも返す");
});

test("同じ resource_key でも正規化 URL が違う行（別のパス・別のクエリ）は使わない", () => {
  const rows = [row("x", "GET", "active", "2026-01-01T00:00:00.000000", "https://agents.seller.example/api/pay/x402?v=2")];
  assert.equal(pickMethodFallbackRow(rows, URL_, "POST"), null);
});

test("行が無ければ null", () => {
  assert.equal(pickMethodFallbackRow([], URL_, "POST"), null);
});
