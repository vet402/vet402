// 文字だけの答えのヘッダ（2026-12-28）。
// 名指しの道（/index.md など）は中身が 1 つなのでキャッシュしてよい。Accept で選ばれた答えは、同じ URL に HTML もあるので
// no-store にする（Next は HTML の Vary を上書きするので、Vary だけに頼らない）。
import type { NextRequest } from "next/server";
import { markdownResponse } from "@/lib/markdown/response";
import { NEGOTIATED_HEADER } from "./paths";

/** 同じ URL に HTML もある答え。Accept と User-Agent の両方で選ばれるので、どこのキャッシュにも残さない。 */
export function asNegotiated(res: Response): Response {
  const headers = new Headers(res.headers);
  headers.set("Cache-Control", "private, no-store");
  headers.set("Vary", "Accept, User-Agent");
  return new Response(res.body, { status: res.status, headers });
}

export function frontDoorMarkdown(request: NextRequest, body: string, canonicalPath?: string): Response {
  const res = markdownResponse(body, 3600, canonicalPath);
  if (request.headers.get(NEGOTIATED_HEADER) === "1") return asNegotiated(res);
  res.headers.set("Vary", "Accept");
  return res;
}
