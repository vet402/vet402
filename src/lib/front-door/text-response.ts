// 文字だけの答えのヘッダ（2026-12-28）。
// 名指しの道（/index.md など）は中身が 1 つなのでキャッシュしてよい。Accept で選ばれた答えは、同じ URL に HTML もあるので
// no-store にする（Next は HTML の Vary を上書きするので、Vary だけに頼らない）。
import type { NextRequest } from "next/server";
import { markdownResponse } from "@/lib/markdown/response";
import { NEGOTIATED_HEADER } from "./paths";

export function frontDoorMarkdown(request: NextRequest, body: string, canonicalPath?: string): Response {
  const res = markdownResponse(body, 3600, canonicalPath);
  if (request.headers.get(NEGOTIATED_HEADER) === "1") res.headers.set("Cache-Control", "private, no-store");
  res.headers.set("Vary", "Accept");
  return res;
}
