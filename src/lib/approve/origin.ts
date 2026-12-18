import { getAppEnv } from "@/lib/config/env";

const PROD_HOSTS = new Set(["vet402.com", "www.vet402.com"]);

/** POST on /api/approve/[id]/sign|reject must come from the approve page origin. */
export function validateApprovePostOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  let host: string;
  try {
    host = new URL(origin).hostname;
  } catch {
    return false;
  }
  if (getAppEnv() === "development") {
    return host === "localhost" || host === "127.0.0.1" || PROD_HOSTS.has(host);
  }
  return PROD_HOSTS.has(host);
}