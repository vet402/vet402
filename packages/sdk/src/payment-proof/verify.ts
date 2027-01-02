import { recoverTypedDataAddress } from "viem";
import { commitmentOf, FIELDS, isAudience, isEpoch, isHex32, isListWindow, isLocator, isProofWindow, listTypedData, MAX_PROOF_BYTES, MAX_REVOKED, proofTypedData, READ, rootOf } from "./format.js";
import type { Field, FieldName, RevocationList } from "./format.js";

/** What the reader of the proof saw on the chain. `transfers` are the token movements inside the transaction. */
export type ChainFacts = { network: string; hash: string; success: boolean; time: number; transfers: { asset: string; from: string; to: string; amount: string }[] };
export type VerifyOptions = {
  /** Seconds. */
  now: number;
  /** The reader's own name, as it was given to the payer. */
  audience: string;
  chain: ChainFacts | null;
  /** Read from the proof's `revocation_locator` just before. */
  revocation_list: unknown;
  /** The highest epoch seen from this payer before, or null. */
  known_epoch: number | null;
};
export type VerifyReason =
  | "invalid_input" | "invalid_signature" | "audience_mismatch" | "not_yet_valid" | "proof_expired"
  | "revoked" | "revocation_unreadable" | "revocation_list_stale" | "chain_not_provided" | "chain_unreadable" | "chain_not_settled" | "chain_mismatch";
export type VerifyResult =
  | { ok: true; payer: string; shown: Partial<Record<FieldName, string>>; hidden: FieldName[]; not_stated: FieldName[]; list_epoch: number | null }
  | { ok: false; reason: VerifyReason };

class Refusal extends Error {
  constructor(readonly reason: VerifyReason) {
    super(reason);
  }
}
const need: (ok: unknown, reason: VerifyReason) => asserts ok = (ok, reason) => {
  if (!ok) throw new Refusal(reason);
};
type Obj = Record<string, unknown>;

/** A plain copy of JSON data. It refuses getters, class instances and more than `max` values, so what is checked cannot change later. */
function copyOf(raw: unknown, max: number): unknown {
  let left = max;
  const copy = (v: unknown, depth: number): unknown => {
    if (--left < 0 || depth > 8) throw new Error("too large");
    if (v === null || typeof v === "boolean" || typeof v === "number" || (typeof v === "string" && v.length <= MAX_PROOF_BYTES)) return v;
    if (typeof v !== "object") throw new Error("not JSON");
    const list = Array.isArray(v);
    if (list ? v.length > left : Object.getPrototypeOf(v) !== Object.prototype && Object.getPrototypeOf(v) !== null) throw new Error("not JSON");
    const read = (key: string) => {
      const d = Object.getOwnPropertyDescriptor(v, key);
      if (!d || !("value" in d)) throw new Error("not JSON");
      return copy(d.value, depth + 1);
    };
    return list ? Array.from({ length: v.length }, (_, i) => read(String(i))) : Object.fromEntries(Object.keys(v).map((k) => [k, read(k)]));
  };
  return copy(raw, 0);
}

/** `raw` as a plain object with exactly `keys`. */
function shapeOf(raw: unknown, keys: string, reason: VerifyReason, max = 200): Obj {
  let v: unknown = null;
  try {
    v = copyOf(raw, max);
  } catch {
    // Reported below.
  }
  need(typeof v === "object" && v !== null && !Array.isArray(v) && Object.keys(v).sort().join() === keys, reason);
  return v as Obj;
}

const SIGNATURE = /^0x[0-9a-fA-F]{130}$/;
async function signerOf(data: ReturnType<typeof proofTypedData> | ReturnType<typeof listTypedData>, signature: unknown): Promise<string> {
  need(typeof signature === "string" && SIGNATURE.test(signature), "invalid_signature");
  try {
    return (await recoverTypedDataAddress({ ...data, signature: signature as `0x${string}` } as Parameters<typeof recoverTypedDataAddress>[0])).toLowerCase();
  } catch {
    throw new Refusal("invalid_signature");
  }
}

function readFields(raw: unknown) {
  need(typeof raw === "object" && raw !== null && !Array.isArray(raw), "invalid_input");
  const given = raw as Obj;
  const shown: Partial<Record<FieldName, string>> = {};
  const hidden: FieldName[] = [];
  const not_stated: FieldName[] = [];
  const root: [FieldName, Field["mode"], `0x${string}`][] = [];
  need(Object.keys(given).every((k) => (FIELDS as readonly string[]).includes(k)), "invalid_input");
  for (const name of FIELDS) {
    if (!Object.hasOwn(given, name)) {
      need(name === "resource", "invalid_input");
      not_stated.push(name);
      continue;
    }
    const mode = (given[name] as Obj | null)?.mode;
    if (mode === "hidden") {
      need(name !== "network" && name !== "tx_hash", "invalid_input");
      const { commitment } = shapeOf(given[name], "commitment,mode", "invalid_input");
      need(isHex32(commitment), "invalid_input");
      hidden.push(name);
      root.push([name, mode, commitment]);
    } else {
      need(mode === "shown", "invalid_input");
      const { value, salt } = shapeOf(given[name], "mode,salt,value", "invalid_input");
      need(typeof value === "string" && READ[name](value) === value && typeof salt === "string" && /^[0-9a-f]{64}$/.test(salt), "invalid_input");
      shown[name] = value;
      root.push([name, mode, commitmentOf(name, value, salt)]);
    }
  }
  return { shown, hidden, not_stated, root: rootOf(root) };
}

/** The epoch of a list that this payer signed for this locator and network, and that does not name the proof. */
async function checkList(raw: unknown, want: { locator: string; network: string; payer: string; nonce: unknown }, now: number, known: number | null): Promise<number> {
  const l = shapeOf(raw, "epoch,expires_at,issued_at,locator,network,revoked,signature,type", "revocation_unreadable", MAX_REVOKED + 50);
  need(l.type === "payment_proof_revocations.v1" && l.locator === want.locator && l.network === want.network && isEpoch(l.epoch) && isListWindow(l.issued_at, l.expires_at), "revocation_unreadable");
  need(Array.isArray(l.revoked) && l.revoked.length <= MAX_REVOKED && l.revoked.every(isHex32), "revocation_unreadable");
  const list = l as unknown as RevocationList;
  need((await signerOf(listTypedData(list), list.signature)) === want.payer, "invalid_signature");
  need(!list.revoked.includes(want.nonce as `0x${string}`), "revoked");
  need(list.issued_at <= now && now < list.expires_at && (known === null || list.epoch >= known), "revocation_list_stale");
  return list.epoch;
}

/** One token movement in the transaction must leave the payer and agree with every field that is shown. */
function checkChain(raw: unknown, payer: string, shown: Partial<Record<FieldName, string>>): void {
  need(raw !== null && raw !== undefined, "chain_not_provided");
  const c = shapeOf(raw, "hash,network,success,time,transfers", "chain_unreadable", 20_000);
  need(typeof c.success === "boolean" && typeof c.hash === "string" && typeof c.network === "string" && Number.isSafeInteger(c.time) && Array.isArray(c.transfers), "chain_unreadable");
  need(c.success, "chain_not_settled");
  need(READ.tx_hash(c.hash) === shown.tx_hash && c.network === shown.network && (shown.tx_time === undefined || String(c.time) === shown.tx_time), "chain_mismatch");
  const agrees = (name: "amount" | "asset" | "pay_to", v: unknown) => typeof v === "string" && READ[name](v) !== null && (shown[name] === undefined || READ[name](v) === shown[name]);
  need((c.transfers as (Obj | null)[]).some((t) => t !== null && typeof t.from === "string" && t.from.toLowerCase() === payer && agrees("asset", t.asset) && agrees("pay_to", t.to) && agrees("amount", t.amount)), "chain_mismatch");
}

/**
 * Says whether a wallet signed this proof for this reader, whether the proof is still good, and whether that wallet paid in
 * the transaction. It reads nothing by itself: the time, the revocation list and the chain facts are given to it.
 * A hidden field is listed in `hidden` and is not compared with the chain.
 */
export async function verifyPaymentProof(raw: unknown, options: VerifyOptions): Promise<VerifyResult> {
  try {
    const { now, audience, chain, revocation_list, known_epoch } = options;
    need(Number.isSafeInteger(now) && isAudience(audience) && (known_epoch === null || isEpoch(known_epoch)), "invalid_input");
    const p = shapeOf(raw, "audience,fields,not_after,not_before,proof_nonce,revocation_locator,signature,type", "invalid_input");
    need(Buffer.byteLength(JSON.stringify(p)) <= MAX_PROOF_BYTES, "invalid_input");
    const { proof_nonce, revocation_locator: locator } = p;
    need(p.type === "payment_proof.v1" && isHex32(proof_nonce) && isAudience(p.audience) && (locator === null || isLocator(locator)) && isProofWindow(p.not_before, p.not_after, locator), "invalid_input");
    const [not_before, not_after] = [p.not_before as number, p.not_after as number];
    const { shown, hidden, not_stated, root } = readFields(p.fields);
    const payer = await signerOf(proofTypedData({ proof_nonce, audience: p.audience, not_before, not_after, revocation_locator: locator }, shown.network!, root), p.signature);
    need(p.audience === audience, "audience_mismatch");
    need(now >= not_before, "not_yet_valid");
    need(now < not_after, "proof_expired");
    checkChain(chain, payer, shown);
    const list_epoch = locator === null ? null : await checkList(revocation_list, { locator, network: shown.network!, payer, nonce: proof_nonce }, now, known_epoch);
    return { ok: true, payer, shown, hidden, not_stated, list_epoch };
  } catch (e) {
    return { ok: false, reason: e instanceof Refusal ? e.reason : "invalid_input" };
  }
}
