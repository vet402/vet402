import { secureCompare } from "@/lib/util/secure-compare";

export function protectBridgeApiKey(): string | null {
  const key = process.env.PROTECT_VET402_API_KEY?.trim();
  return key || null;
}

export function authorizeProtectBridge(request: Request): boolean {
  const secret = protectBridgeApiKey();
  if (!secret) return false;
  const auth = request.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
  if (!m) return false;
  const token = m[1]!.trim();
  return token.length > 0 && secureCompare(token, secret);
}