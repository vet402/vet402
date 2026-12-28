import type { NextRequest } from "next/server";
import { renderEntryMarkdown } from "@/lib/front-door/entry";
import { frontDoorMarkdown } from "@/lib/front-door/text-response";

export const dynamic = "force-dynamic";

/** 短い入口。/AGENTS.md・/skill.md・/index.html.md と、Accept: text/markdown のホームも同じ中身（src/lib/front-door/paths.ts）。 */
export function GET(request: NextRequest) {
  return frontDoorMarkdown(request, renderEntryMarkdown());
}
