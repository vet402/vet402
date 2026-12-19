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
  // SPEC_GAP: spec_v2.2.md §4.4 lines 880-891 have no not-yet-valid or invalid-datetime code.
  if (!Number.isFinite(issued) || !Number.isFinite(expires)) {
    return failure(
      {
        reason_code: "mandate_datetime_invalid",
        requires_refundability: mandate.requires_refundability,
      },
      at,
    );
  }
  if (issued > at.getTime()) {
    return failure(
      {
        reason_code: "mandate_not_yet_valid",
        requires_refundability: mandate.requires_refundability,
      },
      at,
    );
  }
  if (at.getTime() >= expires) {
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
    // real verifier or verification key is specified. Fail closed. Closest
    // listed code: mandate_zk_proof_invalid (lines 889). Over-cap zk also
    // returns this code until a real verifier exists.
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
    // SPEC_GAP: spec_v2.2.md §4.4 line 58 asks for "within cap", but minimal
    // + proof_system none hides the cap. hash(nonce, requested) can confirm
    // an exact-amount mandate. A mismatch cannot tell under-cap from over-cap.
    // Closest listed code would be mandate_budget_exceeded (line 887), which
    // is false for requested 400000 against a 500000 commitment.
    return failure(
      {
        reason_code: "mandate_budget_unverified",
        origin_allowed: originOk,
        within_budget: null,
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

  const nonceStatus = await consumeMandateNonce(mandate.chain_id, mandate.nonce);
  if (nonceStatus === "unavailable") {
    // SPEC_GAP: §4.4 has no retryable nonce-store failure code. Response
    // schema lines 863-893 also have no retryable field.
    return failure(
      {
        reason_code: "mandate_nonce_check_unavailable",
        origin_allowed: originOk,
        within_budget: true,
        revoked: false,
        requires_refundability: mandate.requires_refundability,
      },
      at,
    );
  }
  if (nonceStatus === "reused") {
    // SPEC_GAP: §4.4 line 885 lists mandate_revoked, which is a different event.
    return failure(
      {
        reason_code: "mandate_nonce_reused",
        origin_allowed: originOk,
        within_budget: true,
        revoked: false,
        requires_refundability: mandate.requires_refundability,
      },
      at,
    );
  }

  return success(mandate, at);
}
