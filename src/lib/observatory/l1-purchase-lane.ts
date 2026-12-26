/** cron の lane 引数。無しは普段の回。own_chain が 1 つだけなら専用回。それ以外は invalid。 */
export function resolveL1PurchaseLane(searchParams: URLSearchParams): "daily" | "own_chain" | "invalid" {
  const lanes = searchParams.getAll("lane");
  if (lanes.length === 0) return "daily";
  if (lanes.length === 1 && lanes[0] === "own_chain") return "own_chain";
  return "invalid";
}
