// まだ試していない掲載の並べ方と、行に足す印（無料の find と MCP で同じ）。入口: untestedByFit、pathTemplateField。
import { compareListingsByJobFit } from "@/lib/find/rank";
import type { JobRoles } from "@/lib/find/fit";
import { fitInputFirst } from "@/lib/find/input-fit";
import type { FoundListing } from "@/lib/mcp/reads";
import { isPathTemplate } from "@/lib/observatory/path-template";

/** 候補と同じ合い方の順に並べる。同じなら読んだ順（id）のまま。頼んだ入力を取れない掲載は後ろ。 */
export const untestedByFit = (askedFor: string | null, rows: readonly FoundListing[], job: JobRoles): FoundListing[] =>
  fitInputFirst(askedFor, [...rows].sort((a, b) => compareListingsByJobFit(a, b, job)));

/** URL に値を入れる所（:network、{address}）が残っている掲載の印。 */
export const pathTemplateField = (url: string): { path_template?: true } => (isPathTemplate(url) ? { path_template: true } : {});
