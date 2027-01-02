import { isAddress, keccak256, stringToHex, zeroAddress } from "viem";
import {
  MAX_PURPOSE_LENGTH,
  MAX_TERMS_DURATION_MS,
  MAX_TOTAL_UNITS,
} from "./constants.js";
import { oneApprovalRowForChain } from "./chain-row.js";
import { UINT48_MAX, clockOk } from "./permit2-allowance.js";
import type { OneApprovalTerms, ValidatedOneApprovalTerms } from "./types.js";

const TERM_KEYS = [
  "owner",
  "spender",
  "chain_id",
  "token",
  "total_units",
  "expires_at_ms",
  "purpose",
] as const;

const UINT160_MAX = (1n << 160n) - 1n;
const MAX_TOTAL = BigInt(MAX_TOTAL_UNITS);

export type TermsValidationFailure =
  | "unknown_field"
  | "invalid_shape"
  | "unsupported_chain"
  | "unsupported_token"
  | "invalid_owner"
  | "invalid_spender"
  | "owner_equals_spender"
  | "invalid_total_units"
  | "total_units_zero"
  | "total_units_decimal"
  | "total_units_over_cap"
  | "total_units_uint160"
  | "invalid_expires_at"
  | "expires_in_past"
  | "expires_over_max_window"
  | "expires_uint48"
  | "invalid_purpose"
  | "purpose_empty"
  | "purpose_too_long"
  | "invalid_now";

export type TermsValidationResult =
  | { ok: true; terms: ValidatedOneApprovalTerms }
  | { ok: false; code: TermsValidationFailure };

function hasOnlyTermKeys(input: Record<string, unknown>): boolean {
  for (const key of Object.keys(input)) {
    if (!(TERM_KEYS as readonly string[]).includes(key)) return false;
  }
  return true;
}

function parseUnitsString(raw: unknown): bigint | null {
  if (typeof raw !== "string" || raw.length === 0) return null;
  if (!/^(?:0|[1-9]\d{0,59})$/.test(raw)) return null;
  return BigInt(raw);
}

function asAddress(raw: unknown): `0x${string}` | null {
  // isAddress also refuses a mixed-case address whose checksum is wrong.
  if (typeof raw !== "string" || !isAddress(raw) || raw === zeroAddress) return null;
  return raw;
}

/** Only `true` opens the chains where USDC is real money. */
export type ValidateTermsOptions = { allowMainnet?: unknown };

/**
 * Validate one-approval terms. Base Sepolia passes without options; mainnet chains need `{ allowMainnet: true }`.
 * `nowMs` is passed in so this module stays free of clocks.
 */
export function validateTerms(input: unknown, nowMs: number, options?: ValidateTermsOptions): TermsValidationResult {
  if (!clockOk(nowMs)) return { ok: false, code: "invalid_now" };
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, code: "invalid_shape" };
  }
  const obj = input as Record<string, unknown>;
  if (!hasOnlyTermKeys(obj)) return { ok: false, code: "unknown_field" };

  const owner = asAddress(obj.owner);
  const spender = asAddress(obj.spender);
  const token = asAddress(obj.token);
  const chainId = obj.chain_id;
  const expiresAt = obj.expires_at_ms;
  const purpose = obj.purpose;

  if (!owner) return { ok: false, code: "invalid_owner" };
  if (!spender) return { ok: false, code: "invalid_spender" };
  if (owner.toLowerCase() === spender.toLowerCase()) return { ok: false, code: "owner_equals_spender" };
  if (!token) return { ok: false, code: "unsupported_token" };
  if (typeof chainId !== "number" || !Number.isInteger(chainId)) return { ok: false, code: "unsupported_chain" };
  const row = oneApprovalRowForChain(chainId);
  if (!row) return { ok: false, code: "unsupported_chain" };
  if (!row.testnet && options?.allowMainnet !== true) {
    return { ok: false, code: "unsupported_chain" };
  }
  if (token.toLowerCase() !== row.asset.toLowerCase()) return { ok: false, code: "unsupported_token" };

  const units = parseUnitsString(obj.total_units);
  if (units === null) {
    if (typeof obj.total_units === "string" && obj.total_units.includes(".")) {
      return { ok: false, code: "total_units_decimal" };
    }
    return { ok: false, code: "invalid_total_units" };
  }
  if (units === 0n) return { ok: false, code: "total_units_zero" };
  if (units > UINT160_MAX) return { ok: false, code: "total_units_uint160" };
  if (units > MAX_TOTAL) return { ok: false, code: "total_units_over_cap" };

  if (typeof expiresAt !== "number" || !Number.isSafeInteger(expiresAt)) {
    return { ok: false, code: "invalid_expires_at" };
  }
  if (expiresAt <= nowMs) return { ok: false, code: "expires_in_past" };
  if (expiresAt > nowMs + MAX_TERMS_DURATION_MS) return { ok: false, code: "expires_over_max_window" };
  const expiresSec = BigInt(Math.floor(expiresAt / 1000));
  if (expiresSec <= BigInt(Math.floor(nowMs / 1000))) return { ok: false, code: "expires_in_past" };
  if (expiresSec > UINT48_MAX) return { ok: false, code: "expires_uint48" };

  if (typeof purpose !== "string") return { ok: false, code: "invalid_purpose" };
  if (purpose.length === 0) return { ok: false, code: "purpose_empty" };
  if (purpose.length > MAX_PURPOSE_LENGTH) return { ok: false, code: "purpose_too_long" };

  const terms: ValidatedOneApprovalTerms = {
    owner,
    spender,
    chain_id: chainId,
    token,
    total_units: obj.total_units as string,
    expires_at_ms: expiresAt,
    purpose,
    totalUnits: units,
    expiresAtMs: expiresAt,
  };
  return { ok: true, terms: Object.freeze(terms) };
}

/** One name for one approval. Other terms give another name, and the case of an address does not matter. */
export function termsId(terms: OneApprovalTerms): `0x${string}` {
  const { owner, spender, chain_id, token, total_units, expires_at_ms, purpose } = terms;
  return keccak256(stringToHex(JSON.stringify([owner.toLowerCase(), spender.toLowerCase(), chain_id, token.toLowerCase(), total_units, expires_at_ms, purpose])));
}

/** Re-run validation on already-parsed terms (defense against mutation after freeze). */
export function revalidateTerms(
  terms: ValidatedOneApprovalTerms,
  nowMs: number,
): TermsValidationResult {
  return validateTerms(
    {
      owner: terms.owner,
      spender: terms.spender,
      chain_id: terms.chain_id,
      token: terms.token,
      total_units: terms.total_units,
      expires_at_ms: terms.expires_at_ms,
      purpose: terms.purpose,
    },
    nowMs,
    { allowMainnet: true }, // The caller opted in when these terms were validated. This only checks that they still hold.
  );
}
