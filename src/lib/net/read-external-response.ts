// ============================================================
// 外の相手（売り手・目録 API・チェーン RPC）の HTTP 応答を、展開後の大きさで
// 上限してから JSON にする（audit-inputs 2026-12-26）。
//
// read-capped.ts は UTF-8 文字列を返す。このモジュールは「1 バイト超えたら
// 大きすぎる」と呼び手が分岐できる形で JSON を返す。
// ============================================================
import { readBodyCapped, readBodyCappedDetailed } from "@/lib/net/read-capped";

/** CDP Bazaar / 402index の 1 ページ（limit=100）。本番で数 MB ありうるので 8 MiB（2026-10-04 の 35k 行同期で 1 ページが最大でも数 MB 帯）。 */
export const EXTERNAL_CATALOG_PAGE_MAX_BYTES = 8 * 1024 * 1024;

/** MPP directory 1 回の JSON。 */
export const EXTERNAL_MPP_DIRECTORY_MAX_BYTES = 8 * 1024 * 1024;

/** 売り手 402 / well-known 本文。L0 の無料プローブと同じ桁（64 KiB）。 */
export const EXTERNAL_SELLER_402_MAX_BYTES = 64 * 1024;

/** /.well-known/x402 manifest 1 件（resources 配列）。実測は KiB 帯だが KiB 宣言を数千並べられる。 */
export const EXTERNAL_WELL_KNOWN_MANIFEST_MAX_BYTES = 1024 * 1024;

/** Circle Gateway など単発の小さな API 応答。 */
export const EXTERNAL_SMALL_JSON_MAX_BYTES = 256 * 1024;

export class ExternalBodyTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`external_body_too_large:${maxBytes}`);
    this.name = "ExternalBodyTooLargeError";
  }
}

/** 読む必要が無いとき本文ストリームを止める（ヘッダだけで済んだ 402 など）。 */
export async function cancelResponseBody(res: Response): Promise<void> {
  const body = res.body as { cancel?: () => Promise<void> } | null | undefined;
  if (!body?.cancel) return;
  try {
    await body.cancel();
  } catch {
    /* already closed */
  }
}

export type ReadExternalJsonResult =
  | { ok: true; value: unknown }
  | { ok: false; reason: "too_large" | "invalid_json" | "read_failed"; maxBytes: number };

/**
 * 応答本文を最大 `maxBytes` まで読み JSON.parse する。`maxBytes` を 1 バイトでも超えたら
 * ストリームを cancel し `{ ok: false, reason: "too_large" }` を返す（一部を正しい JSON として使わない）。
 */
export async function readExternalJson(res: Response, maxBytes: number): Promise<ReadExternalJsonResult> {
  if (maxBytes <= 0) return { ok: false, reason: "too_large", maxBytes };
  const read = await readBodyCappedDetailed(res, maxBytes + 1);
  if (read.bytes > maxBytes) return { ok: false, reason: "too_large", maxBytes };
  if (read.error) return { ok: false, reason: "read_failed", maxBytes };
  try {
    return { ok: true, value: JSON.parse(read.text) as unknown };
  } catch {
    return { ok: false, reason: "invalid_json", maxBytes };
  }
}

/** 上限付きで UTF-8 テキストだけ欲しいとき（非 JSON）。超えたら null。 */
export async function readExternalText(res: Response, maxBytes: number): Promise<string | null> {
  const read = await readBodyCappedDetailed(res, maxBytes + 1);
  if (read.error || read.bytes > maxBytes) return null;
  return read.text;
}

/** gateway/api.ts と同じ「超えたら例外」形が欲しいときの薄いラッパー。 */
export async function readExternalJsonOrThrow(res: Response, maxBytes: number): Promise<unknown> {
  const got = await readExternalJson(res, maxBytes);
  if (!got.ok) {
    if (got.reason === "too_large") throw new ExternalBodyTooLargeError(maxBytes);
    throw new Error(`external_json_${got.reason}`);
  }
  return got.value;
}

/** 互換: 文字列だけ切る旧呼び手向け（上限内なら readBodyCapped と同じ）。 */
export async function readExternalBodyCapped(res: Response, maxBytes: number): Promise<string> {
  return readBodyCapped(res, maxBytes);
}