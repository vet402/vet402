// ============================================================
// /observatory/e/[id] の DB 読み取り（2026-11-29）。
// generateMetadata と本体の二重読みを React cache() でリクエスト内だけ共有する。
// リクエストをまたぐキャッシュ（unstable_cache）は使わない: 期限切れの値を返しながら裏で取り直すので、
// アクセスがまばらな id では前回の訪問時点の判定・購入表・noindex が出る。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const SRC = "src/lib/observatory/record-page-cached-reads.ts";
const PAGE = "src/app/observatory/e/[id]/page.tsx";

test("記録頁の読み取りはリクエスト内だけの React cache で、リクエストをまたぐキャッシュを持たない", () => {
  const src = read(SRC);
  assert.match(src, /import \{ cache \} from "react"/);
  assert.match(src, /export const getRecordPageDataCached = cache\(readRecordPageData\)/);
  assert.doesNotMatch(src, /from "next\/cache"|\bunstable_cache\(|revalidate:/);
});

test("generateMetadata と本体は同じ関数で読む（二重の DB 読みをしない）", () => {
  const page = read(PAGE);
  const meta = page.slice(page.indexOf("export async function generateMetadata"), page.indexOf("export default async function"));
  const body = page.slice(page.indexOf("export default async function"));
  assert.match(meta, /await getRecordPageDataCached\(id\)/);
  assert.match(body, /await getRecordPageDataCached\(id\)/);
  assert.doesNotMatch(page, /\bgetEndpointDetail\b|\breadRecordSides\b/);
});

test("記録頁は force-dynamic のまま nonce の CSP を読む", () => {
  const page = read(PAGE);
  assert.match(page, /export const dynamic = "force-dynamic"/);
  assert.match(page, /headers\(\)/);
  assert.match(page, /nonce=\{nonce\}/);
});

test("存在しない id は従来どおり notFound（metadata と本体の両方）", () => {
  const page = read(PAGE);
  assert.equal((page.match(/if \(!data\) notFound\(\);/g) ?? []).length, 2);
  const src = read(SRC);
  // 2026-12-22 費用の第2段 P2: 本体は getEndpointDetail と同じ答えに出品の行を添える readEndpointDetailWithLookup で読む。
  assert.match(src, /const read = await readEndpointDetailWithLookup\(id, \(resourceKey\) => \{[^}]*\}\);\s*if \(!read\) return null;/);
  // getEndpointDetail は同じ関数の detail（無ければ null）なので、無い id の扱いは前と同じ。
  assert.match(
    read("src/lib/observatory/reader.ts"),
    /export async function getEndpointDetail\(id: string\): Promise<EndpointDetail> \{\s*return \(await readEndpointDetailWithLookup\(id\)\)\?\.detail \?\? null;\s*\}/,
  );
});
