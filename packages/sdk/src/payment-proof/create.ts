import { randomBytes } from "node:crypto";
import { commitmentOf, FIELDS, isAudience, isEpoch, isHex32, isListWindow, isLocator, isProofWindow, listTypedData, MAX_PROOF_BYTES, MAX_REVOKED, proofTypedData, READ, rootOf } from "./format.js";
import type { Field, FieldName, PaymentProof, RevocationList } from "./format.js";

export type ProofInput = {
  audience: string;
  not_before: number;
  not_after: number;
  revocation_locator: string | null;
  /** Leave `resource` out to say nothing about it. The network and the transaction are always shown. */
  fields: Record<Exclude<FieldName, "resource">, { value: string; hide?: boolean }> & { resource?: { value: string; hide?: boolean } };
};
export type CreatedProof = {
  ok: true;
  /** The payer's wallet signs this. Then add the signature to `unsigned`. */
  typed_data: ReturnType<typeof proofTypedData>;
  unsigned: Omit<PaymentProof, "signature">;
  /** Hidden values and their salts. Keep them, and do not send them with the proof. */
  kept: Partial<Record<FieldName, { value: string; salt: string }>>;
};
type Refused = { ok: false; reason: "invalid_input" };
const refused = (): Refused => ({ ok: false, reason: "invalid_input" });

/** Takes no key and signs nothing. */
export function createPaymentProof(input: ProofInput): CreatedProof | Refused {
  try {
    const { audience, not_before, not_after, revocation_locator, fields: given } = input;
    if (!isAudience(audience) || (revocation_locator !== null && !isLocator(revocation_locator)) || !isProofWindow(not_before, not_after, revocation_locator)) return refused();
    if (Object.keys(given).some((name) => !(FIELDS as readonly string[]).includes(name))) return refused();
    const fields: PaymentProof["fields"] = {};
    const kept: CreatedProof["kept"] = {};
    const root: [FieldName, Field["mode"], `0x${string}`][] = [];
    let network = "";
    for (const name of FIELDS) {
      const field = given[name];
      if (field === undefined && name === "resource") continue;
      const { value: raw, hide = false } = field!;
      const value = typeof raw === "string" ? READ[name](raw) : null;
      if (value === null || typeof hide !== "boolean" || (hide && (name === "network" || name === "tx_hash"))) return refused();
      if (name === "network") network = value;
      const salt = randomBytes(32).toString("hex");
      const commitment = commitmentOf(name, value, salt);
      if (hide) kept[name] = { value, salt };
      fields[name] = hide ? { mode: "hidden", commitment } : { mode: "shown", value, salt };
      root.push([name, fields[name].mode, commitment]);
    }
    const proof_nonce = `0x${randomBytes(32).toString("hex")}` as const;
    const unsigned = { type: "payment_proof.v1" as const, proof_nonce, audience, not_before, not_after, revocation_locator, fields };
    // 200 bytes is more than the signature adds.
    if (Buffer.byteLength(JSON.stringify(unsigned)) > MAX_PROOF_BYTES - 200) return refused();
    return { ok: true, typed_data: proofTypedData(unsigned, network, rootOf(root)), unsigned, kept };
  } catch {
    return refused();
  }
}

/** The next list of a payer. Raise `epoch` each time, and keep every proof in it until that proof has run out. */
export function createRevocationList(input: Omit<RevocationList, "type" | "signature">): { ok: true; typed_data: ReturnType<typeof listTypedData>; unsigned: Omit<RevocationList, "signature"> } | Refused {
  try {
    const { network, locator, epoch, issued_at, expires_at } = input;
    if (typeof network !== "string" || READ.network(network) === null || !isLocator(locator) || !isEpoch(epoch) || !isListWindow(issued_at, expires_at)) return refused();
    const revoked = [...new Set(input.revoked)].sort();
    if (revoked.length > MAX_REVOKED || !revoked.every(isHex32)) return refused();
    const list = { network, locator, epoch, issued_at, expires_at, revoked };
    return { ok: true, typed_data: listTypedData(list), unsigned: { type: "payment_proof_revocations.v1", ...list } };
  } catch {
    return refused();
  }
}
