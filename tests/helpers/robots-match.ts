// robots.txt の読み方（RFC 9309）の小さな判定器（2026-12-28）。試験が「何が開いて何が閉じるか」を実際の規則で確かめるために使う。
// 当たった規則のうち一番長い物が勝ち、同じ長さなら allow が勝つ。`*` は任意の文字、末尾の `$` は終わり。道は大文字と小文字を分ける。
export type RobotsGroup = { userAgent?: string | string[]; allow?: string | string[]; disallow?: string | string[] };

const asList = (v: string | string[] | undefined) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

function matches(pattern: string, path: string): boolean {
  const end = pattern.endsWith("$");
  const body = (end ? pattern.slice(0, -1) : pattern).split("*").map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*");
  return new RegExp(`^${body}${end ? "$" : ""}`).test(path);
}

/** path は問い合わせの文字列つき（/api/v1/check?url=…）。 */
export function robotsAllows(group: RobotsGroup, path: string): boolean {
  const longest = (rules: string[]) => Math.max(-1, ...rules.filter((r) => r !== "" && matches(r, path)).map((r) => r.length));
  const allow = longest(asList(group.allow));
  const disallow = longest(asList(group.disallow));
  return disallow < 0 || allow >= disallow;
}

/** その名前の相手が従う組。名指しの組があればそれだけに従い、無ければ `*`。 */
export function robotsGroupFor(groups: RobotsGroup[], agent: string): RobotsGroup {
  const named = groups.find((g) => asList(g.userAgent).some((u) => u.toLowerCase() === agent.toLowerCase()));
  return named ?? groups.find((g) => asList(g.userAgent).includes("*"))!;
}
