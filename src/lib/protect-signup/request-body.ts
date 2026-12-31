import { readBodyCappedDetailed } from "@/lib/net/read-capped";

/** Same 64 KiB cap as verify-agreed-terms, MCP, and presign POST bodies. */
export const PROTECT_SIGNUP_READ402_MAX_BODY_BYTES = 64 * 1024;

/** Returns null when the body is larger than the cap or cannot be read. */
export async function readProtectSignupRequestBody(request: Request): Promise<string | null> {
  try {
    const read = await readBodyCappedDetailed(request, PROTECT_SIGNUP_READ402_MAX_BODY_BYTES + 1);
    if (read.bytes > PROTECT_SIGNUP_READ402_MAX_BODY_BYTES || read.error) return null;
    return read.text;
  } catch {
    return null;
  }
}