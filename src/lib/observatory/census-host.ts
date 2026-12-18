// ============================================================
// census のホストの規則の TS 版（2026-12-14 に l1-priority.ts から出した。SQL 版は retest-sellers-sql.ts の censusHostSql）。
//
// resource_key（normalizeResourceKey の出力＝host[:port]/path）の最初の `/` の前を取り、末尾の `:ポート` を落として小文字にする。
// SQL と同じ結果になることは tests/host-lookup-daily.pg.test.ts が実 DB で突き合わせる。
// 末尾の `.` は落とさない（censusHostSql が落とさないため）。/sellers/<host> の sellerHostOf（src/lib/sellers/host.ts）は
// 落とすので、末尾が `.` のホストだけ 2 つの規則で結果が違う。
// 支払いの経路を持ち込まないよう、このファイルは何も import しない。
// ============================================================

/** censusHostSql の TS 版。 */
export function censusHostOfResourceKey(resourceKey: string): string {
  return resourceKey.split("/")[0].replace(/:[0-9]+$/, "").toLowerCase();
}
