/** Max POST body for protect-bridge outcomes (frozen OpenAPI has no explicit cap; 64 KiB). */
export const PROTECT_BRIDGE_OUTCOMES_MAX_BODY_BYTES = 64 * 1024;

export async function readProtectBridgeBody(request: Request): Promise<
  | { ok: true; text: string }
  | { ok: false; status: 413 }
> {
  const len = request.headers.get("content-length");
  if (len) {
    const n = Number(len);
    if (Number.isFinite(n) && n > PROTECT_BRIDGE_OUTCOMES_MAX_BODY_BYTES) {
      return { ok: false, status: 413 };
    }
  }
  const buf = Buffer.from(await request.arrayBuffer());
  if (buf.byteLength > PROTECT_BRIDGE_OUTCOMES_MAX_BODY_BYTES) {
    return { ok: false, status: 413 };
  }
  return { ok: true, text: buf.toString("utf8") };
}