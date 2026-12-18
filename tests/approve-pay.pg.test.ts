import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { privateKeyToAccount } from "viem/accounts";
import { getDb } from "@/lib/db/client";
import { insertApprovalRequest, expiresAtFrom, getApprovalById } from "@/lib/approve/store";
import { handleApprovalSign } from "@/lib/approve/handle-sign";
import { BASE_USDC } from "@/lib/observatory/x402-payer";
import { TERMS_BASE_NETWORK } from "../packages/sdk/src/terms-match";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("approve-pay pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  test("double approval and expiry", async (t) => {
    const db = getDb();
    assert.ok(db);
    await t.before(async () => {
      await db.execute(sql`TRUNCATE payment_approval_requests`);
    });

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

    const account = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
    const nowSec = Math.floor(Date.now() / 1000);
    const authorization = {
      from: account.address,
      to: payTo,
      value: "10000",
      validAfter: "0",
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
}