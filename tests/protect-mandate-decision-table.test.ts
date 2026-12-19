// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/protect-mandate-decision-table.test.ts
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
  allowedOriginsHashForTargetOrigin,
  minimalBudgetCommitment,
} from "@/lib/mandate/eip712";
import {
  clearMandateRevocationCacheForTests,
  setMandateRevocationFetcherForTests,
  setMandateRevocationListVerifierForTests,
} from "@/lib/mandate/revocation";
import { setMandateIssuerVerifierForTests } from "@/lib/mandate/issuer";
import { setMandateZkRangeVerifierForTests } from "@/lib/mandate/zk";
import {
  clearMandateNonceStoreForTests,
  createMemoryMandateNonceStore,
  setMandateNonceStoreForTests,
} from "@/lib/mandate/nonce-store";

const ROOT = process.cwd();
const TABLE_MD = join(ROOT, "tests/fixtures/mandate-verify-decision-table.md");
const TABLE_JSON = join(ROOT, "tests/fixtures/mandate-verify-decision-table.json");

type Cell = boolean | null | string;

type DecisionRow = {
  id: string;
  stage: string;
  case: string;
  valid: boolean;
  revoked: boolean | null;
  within_budget: boolean | null;
  origin_allowed: boolean | null;
  requires_refundability: boolean | null;
  reason_code: string;
  retryable: boolean;
  evidence: string;
};

type DecisionTable = {
  evaluation_order: string[];
  spec_gaps: string[];
  rows: DecisionRow[];
};

const emptyRevocations = async () => ({
  type: "vet402_mandate_revocations.v1" as const,
  revoked_nonces: [] as string[],
});

function parseMdCell(raw: string): Cell {
  const value = raw.trim();
  if (value === "true") return true;
  if (value === "false") return false;
  if (value === "null") return null;
  return value;
}

function parseDecisionTableMd(md: string): DecisionRow[] {
  const lines = md.split("\n").filter((line) => line.startsWith("| ") && !line.startsWith("| id ") && !line.startsWith("| ---"));
  return lines.map((line) => {
    const cols = line.split("|").slice(1, -1).map((c) => c.trim());
    assert.equal(cols.length, 11, line);
    return {
      id: cols[0]!,
      stage: cols[1]!,
      case: cols[2]!,
      valid: parseMdCell(cols[3]!) as boolean,
      revoked: parseMdCell(cols[4]!) as boolean | null,
      within_budget: parseMdCell(cols[5]!) as boolean | null,
      origin_allowed: parseMdCell(cols[6]!) as boolean | null,
      requires_refundability: parseMdCell(cols[7]!) as boolean | null,
      reason_code: cols[8]!,
      retryable: parseMdCell(cols[9]!) as boolean,
      evidence: cols[10]!,
    };
  });
}

function loadTable(): DecisionTable {
  return JSON.parse(readFileSync(TABLE_JSON, "utf8")) as DecisionTable;
}

function resetVerifyState(): void {
  setMandateRevocationFetcherForTests(null);
  setMandateRevocationListVerifierForTests(null);
  clearMandateRevocationCacheForTests();
  setMandateIssuerVerifierForTests(null);
  setMandateZkRangeVerifierForTests(null);
  setMandateNonceStoreForTests(null);
  clearMandateNonceStoreForTests();
}

function armLaterChecks(): void {
  setMandateIssuerVerifierForTests(async () => true);
  setMandateRevocationListVerifierForTests(async () => true);
  setMandateRevocationFetcherForTests(emptyRevocations);
  setMandateNonceStoreForTests(createMemoryMandateNonceStore());
}

afterEach(() => {
  resetVerifyState();
});

function assertRow(
  row: DecisionRow,
  out: VerifyMandateResponse | { error: "invalid_input" },
): void {
  if (row.reason_code === "invalid_mandate_input") {
    assert.deepEqual(out, { error: "invalid_input" }, row.id);
    return;
  }
  assert.equal("error" in out, false, row.id);
  if ("error" in out) return;
  assert.equal(out.valid, row.valid, `${row.id} valid`);
  assert.equal(out.revoked, row.revoked, `${row.id} revoked`);
  assert.equal(out.within_budget, row.within_budget, `${row.id} within_budget`);
  assert.equal(out.origin_allowed, row.origin_allowed, `${row.id} origin_allowed`);
  assert.equal(out.requires_refundability, row.requires_refundability, `${row.id} requires_refundability`);
  assert.equal(out.reason_code, row.reason_code, `${row.id} reason_code`);
  assert.equal(out.retryable, row.retryable, `${row.id} retryable`);
}

async function runRow(row: DecisionRow): Promise<VerifyMandateResponse | { error: "invalid_input" }> {
  resetVerifyState();
  const now = new Date("2026-12-20T00:00:00.000Z");
  switch (row.id) {
    case "FMT-1":
      return verifyMandate({ mandate: { type: "nope" }, requested_amount_base: "1", target_origin: "https://seller.example" });
    case "SIG-1": {
      armLaterChecks();
      const mandate = await buildMinimalExactMandate({ amountBase: 10n });
      const bad = { ...mandate, signature: `${mandate.signature.slice(0, -2)}ff` };
      return verifyMandate(
        { mandate: bad, requested_amount_base: "10", target_origin: "https://seller.example" },
        { now, revocationFetcher: emptyRevocations },
      );
    }
    case "SIG-2": {
      setMandateRevocationListVerifierForTests(async () => true);
      setMandateRevocationFetcherForTests(emptyRevocations);
      const mandate = await buildMinimalExactMandate({ amountBase: 10n });
      return verifyMandate(
        { mandate, requested_amount_base: "10", target_origin: "https://seller.example" },
        { now, revocationFetcher: emptyRevocations },
      );
    }
    case "SIG-3": {
      setMandateRevocationListVerifierForTests(async () => true);
      setMandateRevocationFetcherForTests(emptyRevocations);
      const account = mandateTestAccount();
      const nonce = `0x${"11".repeat(32)}` as const;
      const targetOrigin = "https://seller.example";
      const selfSigned = await signMandateV1(
        {
          type: "mandate.v1",
          adapter_kind: "ap2_intent_v0",
          chain_id: "eip155:8453",
          nonce,
          principal_commitment: `0x${"22".repeat(32)}`,
          delegate_agent: `0x${account.address.slice(2).toLowerCase()}`,
          disclosure_mode: "minimal",
          proof_system: "none",
          budget_commitment: minimalBudgetCommitment(nonce, `0x${"ab".repeat(32)}`, 10n),
          zk_proof_hex: null,
          allowed_origins_hash: allowedOriginsHashForTargetOrigin(targetOrigin),
          requires_refundability: true,
          revocation_source: {
            kind: "https_signed_list",
            locator: "https://issuer.example/mandate-revocations.json",
          },
          issued_at: "2026-01-01T00:00:00.000Z",
          expires_at: "2027-01-01T00:00:00.000Z",
        },
        account,
      );
      return verifyMandate(
        { mandate: selfSigned, requested_amount_base: "10", target_origin: targetOrigin },
        { now, revocationFetcher: emptyRevocations },
      );
    }
    case "SIG-4": {
      armLaterChecks();
      const mandate = await buildMinimalExactMandate({ amountBase: 10n });
      const solana = {
        ...mandate,
        chain_id: "solana:mainnet",
        requires_refundability: true,
      };
      return verifyMandate(
        { mandate: solana, requested_amount_base: "10", target_origin: "https://seller.example" },
        { now, revocationFetcher: emptyRevocations },
      );
    }
    case "DT-1": {
      armLaterChecks();
      const mandate = await buildMinimalExactMandate({
        amountBase: 1n,
        issuedAt: "not-a-datetime",
        expiresAt: "2027-01-01T00:00:00.000Z",
      });
      return verifyMandate(
        { mandate, requested_amount_base: "1", target_origin: "https://seller.example" },
        { now, revocationFetcher: emptyRevocations },
      );
    }
    case "DT-2": {
      armLaterChecks();
      const mandate = await buildMinimalExactMandate({
        amountBase: 1n,
        issuedAt: "2099-01-01T00:00:00.000Z",
        expiresAt: "2100-01-01T00:00:00.000Z",
      });
      return verifyMandate(
        { mandate, requested_amount_base: "1", target_origin: "https://seller.example" },
        { now, revocationFetcher: emptyRevocations },
      );
    }
    case "DT-3": {
      armLaterChecks();
      const mandate = await buildMinimalExactMandate({
        amountBase: 1n,
        issuedAt: "2019-01-01T00:00:00.000Z",
        expiresAt: "2020-01-01T00:00:00.000Z",
      });
      return verifyMandate(
        { mandate, requested_amount_base: "1", target_origin: "https://seller.example" },
        { now, revocationFetcher: emptyRevocations },
      );
    }
    case "REV-1": {
      armLaterChecks();
      const fetcher = async () => "unavailable" as const;
      setMandateRevocationFetcherForTests(fetcher);
      const mandate = await buildMinimalExactMandate({ amountBase: 10n });
      return verifyMandate(
        { mandate, requested_amount_base: "10", target_origin: "https://seller.example" },
        { now, revocationFetcher: fetcher },
      );
    }
    case "REV-2": {
      setMandateIssuerVerifierForTests(async () => true);
      setMandateNonceStoreForTests(createMemoryMandateNonceStore());
      const unsigned = async () => ({ revoked_nonces: [] as string[] });
      setMandateRevocationFetcherForTests(unsigned as never);
      const mandate = await buildMinimalExactMandate({ amountBase: 10n });
      return verifyMandate(
        { mandate, requested_amount_base: "10", target_origin: "https://seller.example" },
        { now, revocationFetcher: unsigned as never },
      );
    }
    case "REV-3": {
      armLaterChecks();
      const issuer = mandateTestAccount();
      const nonce = `0x${"55".repeat(32)}` as const;
      const targetOrigin = "https://seller.example";
      const mandate = await signMandateV1(
        {
          type: "mandate.v1",
          adapter_kind: "erc7710",
          chain_id: "eip155:8453",
          nonce,
          principal_commitment: `0x${"22".repeat(32)}`,
          delegate_agent: `0x${mandateTestDelegateAccount().address.slice(2).toLowerCase()}`,
          disclosure_mode: "minimal",
          proof_system: "none",
          budget_commitment: minimalBudgetCommitment(nonce, `0x${"ab".repeat(32)}`, 10n),
          zk_proof_hex: null,
          allowed_origins_hash: allowedOriginsHashForTargetOrigin(targetOrigin),
          requires_refundability: true,
          revocation_source: { kind: "onchain_erc7710", locator: "0xabc" },
          issued_at: "2026-01-01T00:00:00.000Z",
          expires_at: "2027-01-01T00:00:00.000Z",
        },
        issuer,
      );
      return verifyMandate(
        { mandate, requested_amount_base: "10", target_origin: targetOrigin },
        { now },
      );
    }
    case "REV-4": {
      armLaterChecks();
      const mandate = await buildMinimalExactMandate({ amountBase: 10n });
      const fetcher = async () => ({
        type: "vet402_mandate_revocations.v1" as const,
        revoked_nonces: [mandate.nonce],
      });
      setMandateRevocationFetcherForTests(fetcher);
      return verifyMandate(
        { mandate, requested_amount_base: "10", target_origin: "https://seller.example" },
        { now, revocationFetcher: fetcher },
      );
    }
    case "NONCE-1": {
      armLaterChecks();
      setMandateZkRangeVerifierForTests(async () => ({ ok: true, within_budget: true }));
      const mandate = await buildZkRangeMandate({ maxAmountBase: 10n });
      const req = { mandate, requested_amount_base: "10", target_origin: "https://seller.example" };
      const first = await verifyMandate(req, { now, revocationFetcher: emptyRevocations });
      assert.equal("error" in first, false);
      if (!("error" in first)) assert.equal(first.valid, true);
      const { consumeMandateNonce } = await import("@/lib/mandate/nonce-store");
      assert.equal(await consumeMandateNonce(mandate.chain_id, mandate.nonce), "fresh");
      return verifyMandate(req, { now, revocationFetcher: emptyRevocations });
    }
    case "NONCE-2": {
      armLaterChecks();
      setMandateNonceStoreForTests({
        has: async () => {
          throw new Error("mandate_used_nonces missing");
        },
        consume: async () => {
          throw new Error("mandate_used_nonces missing");
        },
      });
      const mandate = await buildMinimalExactMandate({
        amountBase: 10n,
        nonce: `0x${"ee".repeat(32)}`,
      });
      return verifyMandate(
        { mandate, requested_amount_base: "10", target_origin: "https://seller.example" },
        { now, revocationFetcher: emptyRevocations },
      );
    }
    case "ORIG-1": {
      armLaterChecks();
      const mandate = await buildMinimalExactMandate({
        amountBase: 10n,
        targetOrigin: "https://allowed.example",
      });
      return verifyMandate(
        { mandate, requested_amount_base: "10", target_origin: "https://other.example" },
        { now, revocationFetcher: emptyRevocations },
      );
    }
    case "ORIG-2": {
      armLaterChecks();
      const issuer = mandateTestAccount();
      const nonce = `0x${"11".repeat(32)}` as const;
      const mandate = await signMandateV1(
        {
          type: "mandate.v1",
          adapter_kind: "ap2_intent_v0",
          chain_id: "eip155:8453",
          nonce,
          principal_commitment: `0x${"22".repeat(32)}`,
          delegate_agent: `0x${mandateTestDelegateAccount().address.slice(2).toLowerCase()}`,
          disclosure_mode: "minimal",
          proof_system: "none",
          budget_commitment: minimalBudgetCommitment(nonce, `0x${"ab".repeat(32)}`, 10n),
          zk_proof_hex: null,
          allowed_origins_hash: null,
          requires_refundability: true,
          revocation_source: {
            kind: "https_signed_list",
            locator: "https://issuer.example/mandate-revocations.json",
          },
          issued_at: "2026-01-01T00:00:00.000Z",
          expires_at: "2027-01-01T00:00:00.000Z",
        },
        issuer,
      );
      return verifyMandate(
        { mandate, requested_amount_base: "10", target_origin: "https://other.example" },
        { now, revocationFetcher: emptyRevocations },
      );
    }
    case "BUD-N1": {
      armLaterChecks();
      const mandate = await buildMinimalExactMandate({ amountBase: 500_000n });
      return verifyMandate(
        { mandate, requested_amount_base: "500000", target_origin: "https://seller.example" },
        { now, revocationFetcher: emptyRevocations },
      );
    }
    case "BUD-N2": {
      armLaterChecks();
      const mandate = await buildMinimalExactMandate({ amountBase: 500_000n });
      return verifyMandate(
        { mandate, requested_amount_base: "400000", target_origin: "https://seller.example" },
        { now, revocationFetcher: emptyRevocations },
      );
    }
    case "BUD-Z1": {
      armLaterChecks();
      const mandate = await buildZkRangeMandate({ maxAmountBase: 1_000_000n });
      return verifyMandate(
        { mandate, requested_amount_base: "500000", target_origin: "https://seller.example" },
        { now, revocationFetcher: emptyRevocations },
      );
    }
    case "BUD-Z2": {
      armLaterChecks();
      const mandate = await buildZkRangeMandate({ maxAmountBase: 100_000n });
      return verifyMandate(
        { mandate, requested_amount_base: "200000", target_origin: "https://seller.example" },
        { now, revocationFetcher: emptyRevocations },
      );
    }
    case "BUD-Z3": {
      armLaterChecks();
      const { setMandateZkRangeVerifierForTests } = await import("@/lib/mandate/zk");
      setMandateZkRangeVerifierForTests(async () => ({ ok: true, within_budget: false }));
      const mandate = await buildZkRangeMandate({ maxAmountBase: 100_000n });
      try {
        return await verifyMandate(
          { mandate, requested_amount_base: "200000", target_origin: "https://seller.example" },
          { now, revocationFetcher: emptyRevocations },
        );
      } finally {
        setMandateZkRangeVerifierForTests(null);
      }
    }
    case "BUD-Z4": {
      armLaterChecks();
      const issuer = mandateTestAccount();
      const nonce = `0x${"66".repeat(32)}` as const;
      const targetOrigin = "https://seller.example";
      const mandate = await signMandateV1(
        {
          type: "mandate.v1",
          adapter_kind: "erc7710",
          chain_id: "eip155:8453",
          nonce,
          principal_commitment: `0x${"44".repeat(32)}`,
          delegate_agent: `0x${mandateTestDelegateAccount().address.slice(2).toLowerCase()}`,
          disclosure_mode: "minimal",
          proof_system: "groth16_bn254",
          budget_commitment: minimalBudgetCommitment(nonce, `0x${"ab".repeat(32)}`, 10n),
          zk_proof_hex: `0x${"ab".repeat(48)}`,
          allowed_origins_hash: allowedOriginsHashForTargetOrigin(targetOrigin),
          requires_refundability: true,
          revocation_source: {
            kind: "https_signed_list",
            locator: "https://issuer.example/mandate-revocations.json",
          },
          issued_at: "2026-01-01T00:00:00.000Z",
          expires_at: "2027-01-01T00:00:00.000Z",
        },
        issuer,
      );
      return verifyMandate(
        { mandate, requested_amount_base: "10", target_origin: targetOrigin },
        { now, revocationFetcher: emptyRevocations },
      );
    }
    case "BUD-Z5": {
      armLaterChecks();
      setMandateZkRangeVerifierForTests(async () => ({ ok: true, within_budget: true }));
      const mandate = await buildZkRangeMandate({
        maxAmountBase: 1_000_000n,
        requiresRefundability: true,
      });
      return verifyMandate(
        { mandate, requested_amount_base: "500000", target_origin: "https://seller.example" },
        { now, revocationFetcher: emptyRevocations },
      );
    }
    case "REF-1": {
      armLaterChecks();
      setMandateZkRangeVerifierForTests(async () => ({ ok: true, within_budget: true }));
      const mandate = await buildZkRangeMandate({ maxAmountBase: 10n });
      return verifyMandate(
        { mandate, requested_amount_base: "10", target_origin: "https://seller.example" },
        { now, revocationFetcher: emptyRevocations },
      );
    }
    default:
      throw new Error(`no runner for ${row.id}`);
  }
}

test("decision table markdown rows match the JSON copy", () => {
  const mdRows = parseDecisionTableMd(readFileSync(TABLE_MD, "utf8"));
  const table = loadTable();
  assert.equal(mdRows.length, table.rows.length);
  assert.deepEqual(mdRows, table.rows);
});

test("decision table evaluation order matches the specified stages", () => {
  const table = loadTable();
  assert.deepEqual(table.evaluation_order, [
    "format",
    "signature_issuer",
    "datetime",
    "revocation",
    "nonce",
    "origin",
    "budget_none",
    "budget_zk",
    "refundability",
  ]);
  const stages = [...new Set(table.rows.map((r) => r.stage))];
  for (const stage of stages) {
    assert.equal(table.evaluation_order.includes(stage), true, stage);
  }
});

test("every decision table row matches verifyMandate", async () => {
  const table = loadTable();
  assert.ok(table.rows.length > 0);
  for (const row of table.rows) {
    const out = await runRow(row);
    assertRow(row, out);
  }
});

test("public reason_code lists match the implementation set", async () => {
  const { VERIFY_MANDATE_REASON_CODES } = await import("@/lib/mandate/reason-codes");
  const io = JSON.parse(readFileSync(join(ROOT, "public/schemas/verify_mandate_io.v1.json"), "utf8")) as {
    properties: { response: { properties: { reason_code: { enum: string[] }; retryable?: unknown; requires_refundability: { type: unknown } } } };
  };
  const schemaCodes = io.properties.response.properties.reason_code.enum;
  assert.deepEqual([...schemaCodes].sort(), [...VERIFY_MANDATE_REASON_CODES].sort());

  const openapi = readFileSync(join(ROOT, "docs/openapi.yaml"), "utf8");
  const block = openapi.split("VerifyMandateResponseV1:")[1]?.split("AgentTrustProfileV1:")[0] ?? "";
  const openapiCodes = [...block.matchAll(/^\s+- (mandate_[a-z0-9_]+|revocation_check_unavailable)$/gm)].map((m) => m[1]!);
  assert.deepEqual([...openapiCodes].sort(), [...VERIFY_MANDATE_REASON_CODES].sort());

  const table = loadTable();
  const seen = new Set<string>();
  for (const row of table.rows) {
    const out = await runRow(row);
    if (row.reason_code === "invalid_mandate_input") continue;
    if ("error" in out) {
      assert.fail(`${row.id} returned invalid_input`);
    }
    seen.add(out.reason_code);
  }
  const { setMandateZkRangeVerifierForTests } = await import("@/lib/mandate/zk");
  resetVerifyState();
  armLaterChecks();
  setMandateZkRangeVerifierForTests(async () => ({ ok: false }));
  const zkBad = await buildZkRangeMandate({ maxAmountBase: 1_000_000n });
  const zkOut = await verifyMandate(
    { mandate: zkBad, requested_amount_base: "1", target_origin: "https://seller.example" },
    { now: new Date("2026-12-20T00:00:00.000Z"), revocationFetcher: emptyRevocations },
  );
  setMandateZkRangeVerifierForTests(null);
  assert.equal("error" in zkOut, false);
  if (!("error" in zkOut)) seen.add(zkOut.reason_code);

  assert.deepEqual([...seen].sort(), [...VERIFY_MANDATE_REASON_CODES].sort());
});
