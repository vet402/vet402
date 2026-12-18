import { test, after } from "node:test";
import assert from "node:assert/strict";
import { eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { privateKeyToAccount } from "viem/accounts";
import * as schema from "@/lib/db/schema";
import { __setDbForTests } from "@/lib/db/client";
import { insertApprovalRequest, expiresAtFrom, getApprovalById, takePaymentHeader } from "@/lib/approve/store";
import { handleApprovalSign } from "@/lib/approve/handle-sign";
import { getPaymentApproval } from "@/lib/approve/get";
import { BASE_USDC } from "@/lib/observatory/x402-payer";
import { TERMS_BASE_NETWORK } from "../packages/sdk/src/terms-match";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("approve-pay pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  let sqlClient: ReturnType<typeof postgres> | null = null;

  test("approve-pay pg integration", async (t) => {
    sqlClient = postgres(TEST_DB, { max: 1 });
    const db = drizzle(sqlClient, { schema });
    __setDbForTests(db);

    await t.test("double approval and expiry", async () => {
      await db.execute(sql`TRUNCATE payment_approval_requests`);

      const id = "test-approve-id-1";
      const payTo = "0x1111111111111111111111111111111111111111";
      const expires = expiresAtFrom(new Date());
      await insertApprovalRequest(db, {
        id,
        status: "pending",
        listingUrl: "https://api.example.org/x",
        method: "GET",
        network: TERMS_BASE_NETWORK,
        asset: BASE_USDC,
        amount: "10000",
        payTo,
        resource: { url: "https://api.example.org/x" },
        accepted: {
          scheme: "exact",
          network: TERMS_BASE_NETWORK,
          amount: "10000",
          asset: BASE_USDC,
          payTo,
        },
        x402Version: 2,
        recommendation: "ALLOW",
        checkAsOf: new Date(),
        expiresAt: expires,
      });
      assert.ok(await getApprovalById(db, id));

      const account = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
      const nowSec = Math.floor(Date.now() / 1000);
      const authorization = {
        from: account.address,
        to: payTo,
        value: "10000",
        validAfter: String(nowSec),
        validBefore: String(nowSec + 120),
        nonce: `0x${"ee".repeat(32)}`,
      };
      const signature = await account.signTypedData({
        domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: BASE_USDC },
        types: {
          TransferWithAuthorization: [
            { name: "from", type: "address" },
            { name: "to", type: "address" },
            { name: "value", type: "uint256" },
            { name: "validAfter", type: "uint256" },
            { name: "validBefore", type: "uint256" },
            { name: "nonce", type: "bytes32" },
          ],
        },
        primaryType: "TransferWithAuthorization",
        message: {
          from: authorization.from,
          to: payTo as `0x${string}`,
          value: BigInt(authorization.value),
          validAfter: BigInt(authorization.validAfter),
          validBefore: BigInt(authorization.validBefore),
          nonce: authorization.nonce as `0x${string}`,
        },
      });

      const first = await handleApprovalSign(db, id, { signature, authorization });
      assert.equal(first.code, "approved");

      const second = await handleApprovalSign(db, id, { signature, authorization });
      assert.equal(second.code, "already_approved");

      const expiredId = "test-approve-expired";
      const past = new Date(Date.now() - 60_000);
      await insertApprovalRequest(db, {
        id: expiredId,
        status: "pending",
        listingUrl: "https://api.example.org/y",
        method: "GET",
        network: TERMS_BASE_NETWORK,
        asset: BASE_USDC,
        amount: "10000",
        payTo,
        resource: { url: "https://api.example.org/y" },
        accepted: {
          scheme: "exact",
          network: TERMS_BASE_NETWORK,
          amount: "10000",
          asset: BASE_USDC,
          payTo,
        },
        x402Version: 2,
        recommendation: "ALLOW",
        checkAsOf: past,
        expiresAt: past,
      });
      const row = await getApprovalById(db, expiredId);
      assert.equal(row?.status, "expired");
    });

    await t.test("get_payment_approval returns header only once", async () => {
      await db.execute(sql`TRUNCATE payment_approval_requests`);

      const id = "test-header-once";
      const payTo = "0x1111111111111111111111111111111111111111";
      const expires = expiresAtFrom(new Date());
      await insertApprovalRequest(db, {
        id,
        status: "pending",
        listingUrl: "https://api.example.org/z",
        method: "GET",
        network: TERMS_BASE_NETWORK,
        asset: BASE_USDC,
        amount: "10000",
        payTo,
        resource: { url: "https://api.example.org/z" },
        accepted: {
          scheme: "exact",
          network: TERMS_BASE_NETWORK,
          amount: "10000",
          asset: BASE_USDC,
          payTo,
        },
        x402Version: 2,
        recommendation: "ALLOW",
        checkAsOf: new Date(),
        expiresAt: expires,
      });

      const account = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
      const nowSec = Math.floor(Date.now() / 1000);
      const authorization = {
        from: account.address,
        to: payTo,
        value: "10000",
        validAfter: String(nowSec),
        validBefore: String(nowSec + 120),
        nonce: `0x${"aa".repeat(32)}`,
      };
      const signature = await account.signTypedData({
        domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: BASE_USDC },
        types: {
          TransferWithAuthorization: [
            { name: "from", type: "address" },
            { name: "to", type: "address" },
            { name: "value", type: "uint256" },
            { name: "validAfter", type: "uint256" },
            { name: "validBefore", type: "uint256" },
            { name: "nonce", type: "bytes32" },
          ],
        },
        primaryType: "TransferWithAuthorization",
        message: {
          from: authorization.from,
          to: payTo as `0x${string}`,
          value: BigInt(authorization.value),
          validAfter: BigInt(authorization.validAfter),
          validBefore: BigInt(authorization.validBefore),
          nonce: authorization.nonce as `0x${string}`,
        },
      });
      assert.equal((await handleApprovalSign(db, id, { signature, authorization })).code, "approved");
      assert.ok((await getApprovalById(db, id))?.paymentHeaderValue);

      const first = await getPaymentApproval(db, id);
      assert.notEqual(first, "missing");
      if (first === "missing") return;
      assert.ok(first.payment_header);
      assert.equal(first.payment_header?.value.length > 0, true);

      const second = await getPaymentApproval(db, id);
      if (second === "missing") return;
      assert.equal(second.payment_header, null);
    });

    await t.test("takePaymentHeader is single-use", async () => {
      await db.execute(sql`TRUNCATE payment_approval_requests`);
      const id = "test-take-header";
      const payTo = "0x1111111111111111111111111111111111111111";
      await insertApprovalRequest(db, {
        id,
        status: "approved",
        listingUrl: "https://api.example.org/w",
        method: "GET",
        network: TERMS_BASE_NETWORK,
        asset: BASE_USDC,
        amount: "10000",
        payTo,
        resource: null,
        accepted: {
          scheme: "exact",
          network: TERMS_BASE_NETWORK,
          amount: "10000",
          asset: BASE_USDC,
          payTo,
        },
        x402Version: 2,
        recommendation: "ALLOW",
        checkAsOf: new Date(),
        expiresAt: expiresAtFrom(new Date()),
        paymentHeaderName: "PAYMENT-SIGNATURE",
        paymentHeaderValue: "direct-header",
        headerClearAt: new Date(Date.now() + 600_000),
        approvedAt: new Date(),
      });
      const stored = await db.select().from(schema.paymentApprovalRequests).where(eq(schema.paymentApprovalRequests.id, id));
      assert.equal(stored[0]?.paymentHeaderValue, "direct-header");
      assert.ok(await takePaymentHeader(db, id));
      assert.equal(await takePaymentHeader(db, id), null);
    });
  });

  after(async () => {
    __setDbForTests(null);
    if (sqlClient) await sqlClient.end({ timeout: 5 });
  });
}