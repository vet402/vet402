import type { Hex } from "viem";
import type { MandateRevocationFetcher } from "./revocation";
import { checkMandateRevoked } from "./revocation";
import {
  allowedOriginsHashForTargetOrigin,
  delegateAddress,
  minimalBudgetCommitment,
  parseEvmChainId,
  recoverMandateSigner,
} from "./eip712";
import { verifyMandateIssuer } from "./issuer";
import { consumeMandateNonce } from "./nonce-store";
import type { MandateV1, VerifyMandateResponse } from "./types";
import { mandateV1Schema, verifyMandateInputSchema } from "./types";

export { minimalBudgetCommitment, allowedOriginsHashForTargetOrigin };
export { zkRangeBudgetCommitment } from "./groth16-stub";

function failure(
  partial: Pick<VerifyMandateResponse, "reason_code"> &
    Partial<Omit<VerifyMandateResponse, "reason_code" | "checked_at">>,
  at: Date,
): VerifyMandateResponse {
  return {
    valid: false,
    revoked: partial.revoked ?? null,
    within_budget: partial.within_budget ?? null,
    origin_allowed: partial.origin_allowed ?? null,
    requires_refundability: partial.requires_refundability ?? false,
    reason_code: partial.reason_code,
    checked_at: at.toISOString(),
  };
}

function success(mandate: MandateV1, at: Date): VerifyMandateResponse {
  return {
    valid: true,
    revoked: false,
    within_budget: true,
    origin_allowed: true,
    requires_refundability: mandate.requires_refundability,
    reason_code: "mandate_valid",
    checked_at: at.toISOString(),
  };
}

function checkOrigin(mandate: MandateV1, targetOrigin: string): boolean | null {
  if (mandate.allowed_origins_hash === null) return false;
  const hash = allowedOriginsHashForTargetOrigin(targetOrigin);
  return hash.toLowerCase() === mandate.allowed_origins_hash.toLowerCase();
}

function checkMinimalBudget(mandate: MandateV1, requested_amount_base: string): boolean {
  const requested = BigInt(requested_amount_base);
  const exactCommitment = minimalBudgetCommitment(mandate.nonce as Hex, requested);
  return exactCommitment.toLowerCase() === mandate.budget_commitment.toLowerCase();
}

export type VerifyMandateOptions = {
  now?: Date;
  revocationFetcher?: MandateRevocationFetcher;
};

export async function verifyMandate(
  raw: unknown,
  options: VerifyMandateOptions = {},
): Promise<VerifyMandateResponse | { error: "invalid_input" }> {
  const parsed = verifyMandateInputSchema.safeParse(raw);
  if (!parsed.success) return { error: "invalid_input" };
  const { mandate: rawMandate, requested_amount_base, target_origin } = parsed.data;
  const mandateParsed = mandateV1Schema.safeParse(rawMandate);
  if (!mandateParsed.success) return { error: "invalid_input" };
  const mandate = mandateParsed.data;
  const at = options.now ?? new Date();
  if (parseEvmChainId(mandate.chain_id) === null) {
    return failure({ reason_code: "mandate_signature_invalid" }, at);
  }

  const issued = Date.parse(mandate.issued_at);
  const expires = Date.parse(mandate.expires_at);
  if (!Number.isFinite(issued) || !Number.isFinite(expires) || issued > at.getTime() || at.getTime() >= expires) {
    return failure(
      {
        reason_code: "mandate_expired",
        requires_refundability: mandate.requires_refundability,
      },
      at,
    );
  }

  const recovered = await recoverMandateSigner(mandate);
  const issuerOk = await verifyMandateIssuer(mandate);
  // Production issuer check is fail-closed (SPEC_GAP). A recovered delegate
  // signature is never treated as issuer approval.
  if (!issuerOk || recovered === null) {
    return failure(
      {
        reason_code: "mandate_signature_invalid",
        requires_refundability: mandate.requires_refundability,
      },
      at,
    );
  }
  if (recovered.toLowerCase() === delegateAddress(mandate).toLowerCase()) {
    return failure(
      {
        reason_code: "mandate_signature_invalid",
        requires_refundability: mandate.requires_refundability,
      },
      at,
    );
  }

  const originOk = checkOrigin(mandate, target_origin);
  if (originOk === false) {
    return failure(
      {
        reason_code: "mandate_origin_disallowed",
        origin_allowed: false,
        within_budget: null,
        revoked: null,
        requires_refundability: mandate.requires_refundability,
      },
      at,
    );
  }

  let withinBudget: boolean;
  if (mandate.disclosure_mode === "minimal" && mandate.proof_system === "none") {
    withinBudget = checkMinimalBudget(mandate, requested_amount_base);
  } else if (mandate.disclosure_mode === "zk_range_proof") {
    // SPEC_GAP: spec_v2.2.md §4.4 lines 785-788 select groth16_bn254, but no
    // real verifier or verification key is specified. The plaintext-cap stub
    // is not a range proof. Fail closed. Closest listed code: mandate_zk_proof_invalid
    // (lines 889). No "verifier unavailable" code exists in lines 880-891.
    return failure(
      {
        reason_code: "mandate_zk_proof_invalid",
        origin_allowed: originOk,
        within_budget: false,
        revoked: null,
        requires_refundability: mandate.requires_refundability,
      },
      at,
    );
  } else {
    return failure(
      {
        reason_code: "mandate_zk_proof_invalid",
        origin_allowed: originOk,
        within_budget: false,
        revoked: null,
        requires_refundability: mandate.requires_refundability,
      },
      at,
    );
  }

  if (!withinBudget) {
    return failure(
      {
        reason_code: "mandate_budget_exceeded",
        origin_allowed: originOk,
        within_budget: false,
        revoked: null,
        requires_refundability: mandate.requires_refundability,
      },
      at,
    );
  }

  const rev = await checkMandateRevoked(mandate, options.revocationFetcher);
  if (rev.unavailable) {
    return failure(
      {
        reason_code: "revocation_check_unavailable",
        origin_allowed: originOk,
        within_budget: true,
        revoked: null,
        requires_refundability: mandate.requires_refundability,
      },
      at,
    );
  }
  if (rev.revoked) {
    return failure(
      {
        reason_code: "mandate_revoked",
        origin_allowed: originOk,
        within_budget: true,
        revoked: true,
        requires_refundability: mandate.requires_refundability,
      },
      at,
    );
  }

  const nonceFresh = await consumeMandateNonce(mandate.chain_id, mandate.nonce);
  if (!nonceFresh) {
    return failure(
      {
        reason_code: "mandate_revoked",
        origin_allowed: originOk,
        within_budget: true,
        revoked: true,
        requires_refundability: mandate.requires_refundability,
      },
      at,
    );
  }

  return success(mandate, at);
}
