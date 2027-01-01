// ============================================================
// offer.json の署名（ed25519・RFC 8785 の正規化）。鍵は INVOICE_OFFER_SIGNING_KEY。無い・壊れている時は署名せず null。
// ============================================================
import { createPrivateKey, sign, type KeyObject } from "node:crypto";
import { jcsSerialize } from "@/lib/signing/jcs";
import { offerJsonFields } from "./offer-fields";
import type { InvoiceRow } from "./types";

function loadKey(): { key: KeyObject; kid: string } | null {
  const pem = process.env.INVOICE_OFFER_SIGNING_KEY?.trim();
  if (!pem) return null;
  try {
    const key = createPrivateKey(pem);
    const { crv, x } = key.export({ format: "jwk" });
    if (crv !== "Ed25519" || !x) return null;
    return { key, kid: Buffer.from(x, "base64url").toString("hex").slice(0, 16) };
  } catch {
    return null;
  }
}

/** `sig` は、`sig` 以外の欄を正規化したバイト列への署名（base64url）。 */
export function signedOfferJson(row: InvoiceRow, url: string): Record<string, unknown> | null {
  const loaded = loadKey();
  if (!loaded) return null;
  const fields = { ...offerJsonFields(row, url), kid: loaded.kid };
  return { ...fields, sig: sign(null, Buffer.from(jcsSerialize(fields), "utf8"), loaded.key).toString("base64url") };
}
