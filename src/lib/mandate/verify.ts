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
import { consumeMandateNonce, peekMandateNonce } from "./nonce-store";
import { verifyMandateZkRange } from "./zk";
import type { MandateV1, VerifyMandateResponse } from "./types";
import { mandateV1Schema, verifyMandateInputSchema } from "./types";
import type { VerifyMandateReasonCode } from "./reason-codes";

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
    requires_refundability: partial.requires_refundability ?? null,
    reason_code: partial.reason_code,
    retryable: partial.retryable ?? false,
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
    retryable: false,
    checked_at: at.toISOString(),
  };
}

function checkOrigin(mandate: MandateV1, targetOrigin: string): boolean {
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

  // Stage: signature and issuer. Non-eip155 cannot recover EIP-712 or check refundability.
  if (parseEvmChainId(mandate.chain_id) === null) {
    return failure({ reason_code: "mandate_signature_invalid" }, at);
  }
  const recovered = await recoverMandateSigner(mandate);
  const issuerOk = await verifyMandateIssuer(mandate);
  if (!issuerOk || recovered === null) {
    return failure({ reason_code: "mandate_signature_invalid" }, at);
  }
  if (recovered.toLowerCase() === delegateAddress(mandate).toLowerCase()) {
    return failure({ reason_code: "mandate_signature_invalid" }, at);
  }

  // Stage: datetime. SPEC_GAP codes: mandate_datetime_invalid, mandate_not_yet_valid.
  const issued = Date.parse(mandate.issued_at);
  const expires = Date.parse(mandate.expires_at);
  if (!Number.isFinite(issued) || !Number.isFinite(expires)) {
    return failure({ reason_code: "mandate_datetime_invalid" }, at);
  }
  if (issued > at.getTime()) {
    return failure({ reason_code: "mandate_not_yet_valid" }, at);
  }
  if (at.getTime() >= expires) {
    return failure({ reason_code: "mandate_expired" }, at);
  }

  // Stage: revocation fetch.
  const rev = await checkMandateRevoked(mandate, options.revocationFetcher);
  if (rev.unavailable) {
    return failure({ reason_code: "revocation_check_unavailable", retryable: true }, at);
  }
  if (rev.revoked) {
    return failure({ reason_code: "mandate_revoked", revoked: true }, at);
  }

  // Stage: nonce peek. Consume only after every later stage passes.
  const noncePeek = await peekMandateNonce(mandate.chain_id, mandate.nonce);
  if (noncePeek === "unavailable") {
    return failure(
      { reason_code: "mandate_nonce_check_unavailable", revoked: false, retryable: true },
      at,
    );
  }
  if (noncePeek === "reused") {
    return failure({ reason_code: "mandate_nonce_reused", revoked: false }, at);
  }

  // Stage: origin.
  const originOk = checkOrigin(mandate, target_origin);
  if (!originOk) {
    return failure(
      {
        reason_code: "mandate_origin_disallowed",
        revoked: false,
        origin_allowed: false,
      },
      at,
    );
  }

  // Stage: budget (none / zk).
  let withinBudget: boolean;
  if (mandate.disclosure_mode === "minimal" && mandate.proof_system === "none") {
    withinBudget = checkMinimalBudget(mandate, requested_amount_base);
    if (!withinBudget) {
      return failure(
        {
          reason_code: "mandate_budget_unverified",
          revoked: false,
          origin_allowed: true,
          within_budget: null,
        },
        at,
      );
    }
  } else if (mandate.disclosure_mode === "zk_range_proof") {
    const zk = await verifyMandateZkRange(mandate, requested_amount_base);
    if (zk === "unavailable" || zk.ok === false) {
      return failure(
        {
          reason_code: "mandate_zk_proof_invalid",
          revoked: false,
          origin_allowed: true,
          within_budget: null,
        },
        at,
      );
    }
    if (!zk.within_budget) {
      return failure(
        {
          reason_code: "mandate_budget_exceeded",
          revoked: false,
          origin_allowed: true,
          within_budget: false,
        },
        at,
      );
    }
    withinBudget = true;
  } else {
    return failure(
      {
        reason_code: "mandate_zk_proof_invalid",
        revoked: false,
        origin_allowed: true,
        within_budget: null,
      },
      at,
    );
  }

  // Stage: refundability. eip155 signed field is the check. Other chains never reach here.
  if (parseEvmChainId(mandate.chain_id) === null) {
    return failure(
      {
        reason_code: "mandate_signature_invalid" as VerifyMandateReasonCode,
        revoked: false,
        origin_allowed: true,
        within_budget: withinBudget,
        requires_refundability: null,
      },
      at,
    );
  }

  const nonceStatus = await consumeMandateNonce(mandate.chain_id, mandate.nonce);
  if (nonceStatus === "unavailable") {
    return failure(
      {
        reason_code: "mandate_nonce_check_unavailable",
        revoked: false,
        origin_allowed: true,
        within_budget: true,
        retryable: true,
      },
      at,
    );
  }
  if (nonceStatus === "reused") {
    return failure(
      {
        reason_code: "mandate_nonce_reused",
        revoked: false,
        origin_allowed: true,
        within_budget: true,
      },
      at,
    );
  }

  return success(mandate, at);
}
