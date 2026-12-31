// ============================================================
// validateDashboardOrigin を export する。
// 入口: validateDashboardOrigin。
// ============================================================
import { getAppEnv } from "@/lib/config/env";
import { requestOriginFromHeaders } from "@/lib/site-url";

export function validateDashboardOrigin(request: Request): boolean {
  if (getAppEnv() === "development") return true;

  const origin = request.headers.get("origin");
  if (!origin || origin === "null") return false;

  try {
    const originUrl = new URL(origin);
    if (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") return false;
    const expected = new URL(requestOriginFromHeaders(request.headers));
    return originUrl.origin === expected.origin;
  } catch {
    return false;
  }
}
