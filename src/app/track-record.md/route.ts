import { getTrackRecordCached } from "@/lib/observatory/cached-reads";
import { renderTrackRecordMarkdown } from "@/lib/observatory/track-record";
import { markdownResponse } from "@/lib/markdown/response";
import { logServerErrorSafe } from "@/lib/util/log-safe";

// 組み立ての時に DB が無くても「読めない」を焼き付けないよう、毎回描く（数字は 5 分の Data Cache から）。
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return markdownResponse(renderTrackRecordMarkdown(await getTrackRecordCached()), 300, "/track-record");
  } catch (error) {
    logServerErrorSafe("track_record_md", error);
    const res = markdownResponse(renderTrackRecordMarkdown(null), 0, "/track-record");
    res.headers.set("Cache-Control", "no-store");
    return new Response(res.body, { status: 503, headers: res.headers });
  }
}
