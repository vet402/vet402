import { readBodyCappedDetailed } from "@/lib/net/read-capped";
import { PROTECT_SIGNUP_GENERIC_ERROR } from "@/lib/protect-signup/copy";
import { PROTECT_SIGNUP_READ402_MAX_BODY_BYTES } from "@/lib/protect-signup/request-body";

export async function parseProtectSignupApiResponse(
  res: Response,
): Promise<{ ok: boolean; data: { message?: string; [key: string]: unknown } }> {
  try {
    const read = await readBodyCappedDetailed(res, PROTECT_SIGNUP_READ402_MAX_BODY_BYTES + 1);
    if (read.bytes > PROTECT_SIGNUP_READ402_MAX_BODY_BYTES || read.error) {
      return { ok: false, data: { message: PROTECT_SIGNUP_GENERIC_ERROR } };
    }
    const data = JSON.parse(read.text) as { message?: string; [key: string]: unknown };
    return { ok: res.ok, data };
  } catch {
    return { ok: false, data: { message: PROTECT_SIGNUP_GENERIC_ERROR } };
  }
}