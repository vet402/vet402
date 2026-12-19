import type { Hex } from "viem";
import type { MandateRevocationFetcher } from "./revocation";
import { checkMandateRevoked } from "./revocation";
import {
  allowedOriginsHashForTargetOrigin,
  minimalBudgetCommitment,
  parseEvmChainId,
  verifyMandateEip712Signature,
} from "./eip712";
import { verifyGroth16Bn254RangeProof } from "./groth16-stub";
import type { MandateV1, VerifyMandateResponse } from "./types";
import { mandateV1Schema, verifyMandateInputSchema } from "./types";

export { minimalBudgetCommitment, allowedOriginsHashForTargetOrigin };
export { zkRangeBudgetCommitment, encodeGroth16RangeProofStub } from "./groth16-stub";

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
  if (mandate.allowed_origins_hash === null) return true;
  const hash = allowedOriginsHashForTargetOrigin(targetOrigin);
  return hash.toLowerCase() === mandate.allowed_origins_hash.toLowerCase();
}

function checkMinimalBudget(mandate: MandateV1, requested_amount_base: string): boolean {
  const requested = BigInt(requested_amount_base);
  const exactCommitment = minimalBudgetCommitment(mandate.nonce as Hex, requested);
  return exactCommitment.toLowerCase() === mandate.budget_commitment.toLowerCase();
}

function checkZkBudget(mandate: MandateV1, requested_amount_base: string): boolean {
  if (mandate.proof_system !== "groth16_bn254") return false;
  if (!mandate.zk_proof_hex) return false;
  return verifyGroth16Bn254RangeProof({
    nonce: mandate.nonce as Hex,
    budget_commitment: mandate.budget_commitment as Hex,
    requested_amount_base,
    zk_proof_hex: mandate.zk_proof_hex,
  });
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

  const sigOk = await verifyMandateEip712Signature(mandate);
  if (!sigOk) {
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
    withinBudget = checkZkBudget(mandate, requested_amount_base);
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
        reason_code:
          mandate.disclosure_mode === "zk_range_proof"
            ? "mandate_zk_proof_invalid"
            : "mandate_budget_exceeded",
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

  return success(mandate, at);
}