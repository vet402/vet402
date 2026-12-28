// 覚えやすい URL の 2 つの route が使う、文字の答えの組み立てと、proxy が付けたヘッダの読み。
import type { NextRequest } from "next/server";
import { applyPublicReadCors } from "@/lib/api/public-read-cors";
import { readBodyCapped } from "@/lib/net/read-capped";
import { urlPrefixTextHeaders } from "@/lib/url-prefix/headers";
import { parseShortUrl, type ShortUrlTarget } from "./parse";
import { SHORT_URL_DROPPED_HEADER, SHORT_URL_TARGET_HEADER } from "./proxy";

const COPIED_HEADERS = ["RateLimit-Limit", "RateLimit-Remaining", "RateLimit-Reset", "RateLimit-Policy"] as const;
/** 自分の handler の答えだが、上限なしの読みは足さない（tests/audit-inputs-external-reads.test.ts）。 */
const BODY_MAX_BYTES = 1024 * 1024;

/** ヘッダは呼び手も直に付けられるので、proxy と同じ関数でもう一度読む。request.url は打たれたままの物が残るので読まない。 */
export function shortTargetOf(request: NextRequest): { target: ShortUrlTarget | null; dropped: boolean } {
  return {
    target: parseShortUrl(request.headers.get(SHORT_URL_TARGET_HEADER) ?? ""),
    dropped: request.headers.get(SHORT_URL_DROPPED_HEADER) === "1",
  };
}

export function shortText(status: number, body: string, from: Headers | null, extra: Record<string, string> = {}): Response {
  const headers = new Headers({ ...urlPrefixTextHeaders(), ...extra });
  for (const name of COPIED_HEADERS) {
    const v = from?.get(name);
    if (v) headers.set(name, v);
  }
  return applyPublicReadCors(new Response(body, { status, headers }));
}

export async function shortBody(res: Response): Promise<Record<string, unknown> | null> {
  try {
    const v = JSON.parse(await readBodyCapped(res, BODY_MAX_BYTES)) as unknown;
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export const retryAfterOf = (res: Response, fallback: number) => Math.max(1, Number(res.headers.get("Retry-After")) || fallback);
