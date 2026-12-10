// ============================================================
// MCP 入口の公開定数（route と /docs/mcp で共有・2026-10-28 点検）。
// ============================================================
export const MCP_RATE_LIMIT_CODE = -32029;
export const MCP_DEFAULT_PER_MIN = 120;
export const MCP_FIND_PER_MIN = 30;
export const MCP_SELLER_PER_MIN = 30;
/** 桶 mcp が publicRateLimit に渡す窓。環境変数では上書きしない。 */
export const MCP_BUCKET_WINDOW_MS = 60_000;

/** route の perMin と同じ。正の整数だけ採用し、それ以外は既定に戻す。 */
export function configuredPositiveInt(raw: string | undefined, fallback: number): number {
  const n = Number((raw ?? "").trim());
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

/** 桶 mcp の回数。MCP_RATE_PER_MIN が正の整数ならその値、そうでなければ MCP_DEFAULT_PER_MIN。 */
export function mcpBucketLimit(): number {
  return configuredPositiveInt(process.env.MCP_RATE_PER_MIN, MCP_DEFAULT_PER_MIN);
}

export function mcpBucketWindowMs(): number {
  return MCP_BUCKET_WINDOW_MS;
}

/** 回数は桶の limit、窓は windowMs。60 秒ちょうどは「N a minute」（60 という数字は出さない）。 */
export function mcpCapPhrase(limit: number, windowMs: number): string {
  if (windowMs === 60_000) return `${limit} a minute`;
  if (windowMs > 0 && windowMs % 60_000 === 0) return `${limit} every ${windowMs / 60_000} minutes`;
  if (windowMs > 0 && windowMs % 1000 === 0) return `${limit} every ${windowMs / 1000} seconds`;
  return `${limit} every ${windowMs} ms`;
}

export function mcpBucketCapPhrase(): string {
  return mcpCapPhrase(mcpBucketLimit(), mcpBucketWindowMs());
}
