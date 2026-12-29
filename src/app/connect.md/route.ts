import { renderConnectMarkdown } from "@/lib/connect/connect-markdown";
import { markdownResponse } from "@/lib/markdown/response";

/** /connect の文字だけの版。中身は頁と同じ定数から作る。 */
export function GET() {
  return markdownResponse(renderConnectMarkdown(), 3600, "/connect");
}
