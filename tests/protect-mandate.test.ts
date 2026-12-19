// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/protect-mandate.test.ts
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildMinimalExactMandate,
  buildZkRangeMandate,
  mandateTestAccount,
  mandateTestDelegateAccount,
  signMandateV1,
} from "@/lib/mandate/test-build";
import { verifyMandate } from "@/lib/mandate/verify";
import type { VerifyMandateResponse } from "@/lib/mandate/types";
import {
  clearMandateRevocationCacheForTests,
  setMandateRevocationFetcherForTests,
  setMandateRevocationListVerifierForTests,
} from "@/lib/mandate/revocation";
import { setMandateIssuerVerifierForTests } from "@/lib/mandate/issuer";
import {
  clearMandateNonceStoreForTests,
  setMandateNonceStoreForTests,
} from "@/lib/mandate/nonce-store";
import { allowedOriginsHashForTargetOrigin, minimalBudgetCommitment } from "@/lib/mandate/eip712";

function assertVerified(
  out: VerifyMandateResponse | { error: "invalid_input" },
): asserts out is VerifyMandateResponse {
  assert.equal("error" in out, false);
}

const ROOT = process.cwd();
const emptyRevocations = async () =>
  ({ type: "vet402_mandate_revocations.v1" as const, revoked_nonces: [] });

function armLaterChecks(): void {
  setMandateIssuerVerifierForTests(async () => true);
  setMandateRevocationListVerifierForTests(async () => true);
}

afterEach(() => {
  setMandateRevocationFetcherForTests(null);
  setMandateRevocationListVerifierForTests(null);
  clearMandateRevocationCacheForTests();
  setMandateIssuerVerifierForTests(null);
  setMandateNonceStoreForTests(null);
  clearMandateNonceStoreForTests();
});

test("public mandate.v1.json and verify_mandate_io.v1.json match spec $id", () => {
  const mandate = JSON.parse(readFileSync(join(ROOT, "public/schemas/mandate.v1.json"), "utf8")) as {
    $id?: string;
  };
  assert.equal(mandate.$id, "https://vet402.com/schemas/mandate.v1.json");
  const io = JSON.parse(readFileSync(join(ROOT, "public/schemas/verify_mandate_io.v1.json"), "utf8")) as {
    $id?: string;
  };
  assert.equal(io.$id, "https://vet402.com/schemas/verify_mandate_io.v1.json");
});

test("minimal plus proof_system none cannot set within_budget true", async () => {
  armLaterChecks();
  setMandateRevocationFetcherForTests(emptyRevocations);
  const mandate = await buildMinimalExactMandate({ amountBase: 500_000n });
  const out = await verifyMandate(
    {
      mandate,
      requested_amount_base: "500000",
      target_origin: "https://seller.example",
    },
    { revocationFetcher: emptyRevocations },
  );
  assertVerified(out);
  assert.equal(out.valid, false);
  assert.equal(out.reason_code, "mandate_budget_unverified");
  assert.equal(out.within_budget, null);
  assert.equal(out.origin_allowed, true);
  assert.equal(out.revoked, false);
});

test("minimal: commitment mismatch is unverifiable budget, not mandate_budget_exceeded", async () => {
  armLaterChecks();
  setMandateRevocationFetcherForTests(emptyRevocations);
  const mandate = await buildMinimalExactMandate({ amountBase: 100_000n });
  const out = await verifyMandate({
    mandate,
    requested_amount_base: "200000",
    target_origin: "https://seller.example",
  });
  assertVerified(out);
  assert.equal(out.valid, false);
  assert.notEqual(out.reason_code, "mandate_budget_exceeded");
  assert.equal(out.reason_code, "mandate_budget_unverified");
});

test("zk_range_proof groth16: within max cap", async () => {
  armLaterChecks();
  setMandateRevocationFetcherForTests(emptyRevocations);
  const mandate = await buildZkRangeMandate({ maxAmountBase: 1_000_000n });
  const out = await verifyMandate({
    mandate,
    requested_amount_base: "500000",
    target_origin: "https://seller.example",
  });
  assertVerified(out);
  assert.equal(out.valid, false);
  assert.equal(out.reason_code, "mandate_zk_proof_invalid");
});

test("zk_range_proof over cap still returns mandate_zk_proof_invalid until a real verifier exists", async () => {
  armLaterChecks();
  setMandateRevocationFetcherForTests(emptyRevocations);
  const mandate = await buildZkRangeMandate({ maxAmountBase: 100_000n });
  const out = await verifyMandate({
    mandate,
    requested_amount_base: "200000",
    target_origin: "https://seller.example",
  });
  assertVerified(out);
  assert.equal(out.valid, false);
  assert.equal(out.reason_code, "mandate_zk_proof_invalid");
});

test("expired mandate rejected", async () => {
  armLaterChecks();
  setMandateRevocationFetcherForTests(emptyRevocations);
  const mandate = await buildMinimalExactMandate({
    amountBase: 1n,
    expiresAt: "2020-01-01T00:00:00.000Z",
    issuedAt: "2019-01-01T00:00:00.000Z",
  });
  const out = await verifyMandate(
    {
      mandate,
      requested_amount_base: "1",
      target_origin: "https://seller.example",
    },
    { now: new Date("2026-06-01T00:00:00.000Z") },
  );
  assertVerified(out);
  assert.equal(out.valid, false);
  assert.equal(out.reason_code, "mandate_expired");
});

test("signature mismatch rejected", async () => {
  setMandateRevocationFetcherForTests(emptyRevocations);
  const mandate = await buildMinimalExactMandate({ amountBase: 10n });
  const bad = { ...mandate, signature: `${mandate.signature.slice(0, -2)}ff` };
  const out = await verifyMandate({
    mandate: bad,
    requested_amount_base: "10",
    target_origin: "https://seller.example",
  });
  assertVerified(out);
  assert.equal(out.valid, false);
  assert.equal(out.reason_code, "mandate_signature_invalid");
});

test("disallowed origin rejected", async () => {
  armLaterChecks();
  setMandateRevocationFetcherForTests(emptyRevocations);
  const mandate = await buildMinimalExactMandate({
    amountBase: 10n,
    targetOrigin: "https://allowed.example",
  });
  const out = await verifyMandate({
    mandate,
    requested_amount_base: "10",
    target_origin: "https://other.example",
  });
  assertVerified(out);
  assert.equal(out.valid, false);
  assert.equal(out.reason_code, "mandate_origin_disallowed");
});

test("revoked nonce rejected", async () => {
  armLaterChecks();
  const mandate = await buildMinimalExactMandate({ amountBase: 10n });
  const fetcher = async () => ({
    type: "vet402_mandate_revocations.v1" as const,
    revoked_nonces: [mandate.nonce],
  });
  setMandateRevocationFetcherForTests(fetcher);
  const out = await verifyMandate(
    {
      mandate,
      requested_amount_base: "10",
      target_origin: "https://seller.example",
    },
    { revocationFetcher: fetcher },
  );
  assertVerified(out);
  assert.equal(out.valid, false);
  assert.equal(out.reason_code, "mandate_revoked");
  assert.equal(out.revoked, true);
});

test("revocation check unavailable is fail-closed", async () => {
  armLaterChecks();
  const mandate = await buildMinimalExactMandate({ amountBase: 10n });
  const fetcher = async () => "unavailable" as const;
  setMandateRevocationFetcherForTests(fetcher);
  const out = await verifyMandate(
    {
      mandate,
      requested_amount_base: "10",
      target_origin: "https://seller.example",
    },
    { revocationFetcher: fetcher },
  );
  assertVerified(out);
  assert.equal(out.valid, false);
  assert.equal(out.reason_code, "revocation_check_unavailable");
});

test("onchain_erc7710 revocation source is fail-closed", async () => {
  armLaterChecks();
  setMandateRevocationFetcherForTests(emptyRevocations);
  const issuer = mandateTestAccount();
  const nonce = `0x${"55".repeat(32)}` as const;
  const targetOrigin = "https://seller.example";
  const base = {
    type: "mandate.v1" as const,
    adapter_kind: "erc7710" as const,
    chain_id: "eip155:8453",
    nonce,
    principal_commitment: `0x${"22".repeat(32)}`,
    delegate_agent: `0x${mandateTestDelegateAccount().address.slice(2).toLowerCase()}`,
    disclosure_mode: "minimal" as const,
    proof_system: "none" as const,
    budget_commitment: minimalBudgetCommitment(nonce, `0x${"ab".repeat(32)}`, 10n),
    zk_proof_hex: null,
    allowed_origins_hash: allowedOriginsHashForTargetOrigin(targetOrigin),
    requires_refundability: true,
    revocation_source: { kind: "onchain_erc7710" as const, locator: "0xabc" },
    issued_at: "2026-01-01T00:00:00.000Z",
    expires_at: "2027-01-01T00:00:00.000Z",
  };
  const mandate = await signMandateV1(base, issuer);
  const out = await verifyMandate({
    mandate,
    requested_amount_base: "10",
    target_origin: targetOrigin,
  });
  assertVerified(out);
  assert.equal(out.valid, false);
  assert.equal(out.reason_code, "revocation_check_unavailable");
});

test("production issuer check stays fail-closed without a spec principal", async () => {
  setMandateRevocationFetcherForTests(emptyRevocations);
  setMandateRevocationListVerifierForTests(async () => true);
  const mandate = await buildMinimalExactMandate({ amountBase: 10n });
  const out = await verifyMandate({
    mandate,
    requested_amount_base: "10",
    target_origin: "https://seller.example",
  });
  assertVerified(out);
  assert.equal(out.valid, false);
  assert.equal(out.reason_code, "mandate_signature_invalid");
});
