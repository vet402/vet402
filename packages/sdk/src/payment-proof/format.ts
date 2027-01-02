import { createHash } from "node:crypto";

type Hex = `0x${string}`;
export type FieldName = "amount" | "asset" | "network" | "pay_to" | "resource" | "tx_hash" | "tx_time";
export type Field = { mode: "shown"; value: string; salt: string } | { mode: "hidden"; commitment: Hex };
export type PaymentProof = {
  type: "payment_proof.v1";
  proof_nonce: Hex;
  audience: string;
  not_before: number;
  not_after: number;
  /** Where the payer publishes revoked proofs. Null when this proof can only run out. */
  revocation_locator: string | null;
  fields: Partial<Record<FieldName, Field>>;
  signature: Hex;
};
/** The proofs a payer took back on one network. */
export type RevocationList = {
  type: "payment_proof_revocations.v1";
  network: string;
  locator: string;
  epoch: number;
  issued_at: number;
  expires_at: number;
  revoked: Hex[];
  signature: Hex;
};

/** In the order that the root is made in. */
export const FIELDS: readonly FieldName[] = ["amount", "asset", "network", "pay_to", "resource", "tx_hash", "tx_time"];
export const MAX_PROOF_BYTES = 8192;
export const MAX_REVOKED = 10_000;
const DAY = 86_400;

const address = (v: string) => (/^0x[0-9a-fA-F]{40}$/.test(v) ? v.toLowerCase() : null);
const bytes32 = (v: string) => (/^0x[0-9a-fA-F]{64}$/.test(v) ? v.toLowerCase() : null);
const match = (re: RegExp) => (v: string) => (re.test(v) ? v : null);
/** Each reads one field into the form that is signed and compared, or null. */
export const READ: Record<FieldName, (v: string) => string | null> = {
  amount: match(/^[1-9][0-9]{0,77}$/),
  asset: address,
  network: match(/^eip155:[1-9][0-9]{0,14}$/),
  pay_to: address,
  resource: match(/^[^\p{C}]{1,2048}$/u),
  tx_hash: bytes32,
  tx_time: match(/^[1-9][0-9]{0,14}$/),
};

const sha = (v: unknown): Hex => `0x${createHash("sha256").update(JSON.stringify(v), "utf8").digest("hex")}`;
export const commitmentOf = (name: FieldName, value: string, salt: string): Hex => sha(["vet402.payment_proof.field.v1", name, value, salt]);
/** One hash over every field that the proof has, and how it is given. */
export const rootOf = (fields: readonly (readonly [FieldName, Field["mode"], Hex])[]): Hex => sha(["vet402.payment_proof.fields.v1", fields]);

const isTime = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;
export const isHex32 = (v: unknown): v is Hex => typeof v === "string" && /^0x[0-9a-f]{64}$/.test(v);
export const isAudience = (v: unknown): v is string => typeof v === "string" && /^[^\p{C}]{1,256}$/u.test(v);
export function isLocator(v: unknown): v is string {
  if (typeof v !== "string" || v.length > 2048) return false;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && u.username === "" && u.password === "" && u.hash === "" && u.href === v;
  } catch {
    return false;
  }
}
/** Without a list to ask, a proof runs out after 15 minutes. With one, after 30 days. */
export const isProofWindow = (from: unknown, to: unknown, locator: string | null): boolean => isTime(from) && isTime(to) && to > from && to - from <= (locator === null ? 900 : 30 * DAY);
export const isListWindow = (from: unknown, to: unknown): boolean => isTime(from) && isTime(to) && to > from && to - from <= DAY;
export const isEpoch = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

const domain = (network: string) => ({ name: "Vet402PaymentProof", version: "1", chainId: Number(network.slice("eip155:".length)), verifyingContract: "0x0000000000000000000000000000000000000000" }) as const;
const at = (t: number) => BigInt(t);

/** What the payer's wallet signs. It gives no one a right to move money. */
export const proofTypedData = (p: Omit<PaymentProof, "signature" | "type" | "fields">, network: string, root: Hex) => ({
  domain: domain(network),
  types: { PaymentProof: [
    { name: "statement", type: "string" }, { name: "proof_nonce", type: "bytes32" }, { name: "audience", type: "string" },
    { name: "not_before", type: "uint256" }, { name: "not_after", type: "uint256" }, { name: "field_root", type: "bytes32" }, { name: "revocation_locator", type: "string" },
  ] },
  primaryType: "PaymentProof",
  message: { statement: "vet402.payment_proof.v1.disclose_only", proof_nonce: p.proof_nonce, audience: p.audience, not_before: at(p.not_before), not_after: at(p.not_after), field_root: root, revocation_locator: p.revocation_locator ?? "" },
}) as const;

export const listTypedData = (l: Omit<RevocationList, "signature" | "type">) => ({
  domain: domain(l.network),
  types: { RevocationList: [
    { name: "statement", type: "string" }, { name: "epoch", type: "uint256" }, { name: "issued_at", type: "uint256" },
    { name: "expires_at", type: "uint256" }, { name: "locator", type: "string" }, { name: "revoked_root", type: "bytes32" },
  ] },
  primaryType: "RevocationList",
  message: { statement: "vet402.payment_proof_revocations.v1.publish_only", epoch: at(l.epoch), issued_at: at(l.issued_at), expires_at: at(l.expires_at), locator: l.locator, revoked_root: sha(["vet402.payment_proof.revoked.v1", l.revoked]) },
}) as const;
