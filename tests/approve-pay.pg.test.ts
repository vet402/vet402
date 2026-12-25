import { test, after } from "node:test";
import assert from "node:assert/strict";
import { eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import * as schema from "@/lib/db/schema";
import { __setDbForTests } from "@/lib/db/client";
import {
  insertApprovalRequest,
  expiresAtFrom,
  getApprovalById,
  takePaymentHeader,
  mintApprovalInsertSecrets,
  issueApprovalActionToken,
} from "@/lib/approve/store";
import { handleApprovalSign } from "@/lib/approve/handle-sign";
import { handleApprovalWalletCheck } from "@/lib/approve/handle-wallet-check";
import { handleApprovalReject } from "@/lib/approve/handle-reject";
import { getPaymentApproval } from "@/lib/approve/get";
import { newRetrievalToken } from "@/lib/approve/secrets";
import { APPROVAL_AUTH_VALID_AFTER_LEAD_SEC, APPROVAL_AUTH_VALID_BEFORE_SEC } from "@/lib/approve/constants";
import { resourceId } from "@/lib/ids/canonical";
import { BASE_USDC } from "@/lib/observatory/x402-payer";
import { TERMS_BASE_NETWORK } from "../packages/sdk/src/terms-match";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

// 試験の財布は EOA として読む（本物の Base を読まない）。Hardhat の鍵 #0 は本物の Base で委任されていることがある。
const EOA_CODE = { readWalletCode: async () => undefined };
const DELEGATED_CODE = { readWalletCode: async () => `0xef0100${"22".repeat(20)}` };

const PAY_ACCOUNT = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
const DEFAULT_PAY_TO = "0x1111111111111111111111111111111111111111";

type TestDb = ReturnType<typeof drizzle<typeof schema>>;

async function signEip3009(
  account: PrivateKeyAccount,
  payTo: string,
  amount: string,
  nonce: string,
  nowSec: number,
): Promise<{ signature: string; authorization: Record<string, string> }> {
  const authorization = {
    from: account.address,
    to: payTo,
    value: amount,
    // The page's own window. A 120 second window sat exactly on APPROVAL_SIGN_MIN_REMAINING_SEC, so one clock tick
    // between signing and checking turned "approved" into "authorization_expired" (CI, 2026-12-25).
    validAfter: String(nowSec - APPROVAL_AUTH_VALID_AFTER_LEAD_SEC),
    validBefore: String(nowSec + APPROVAL_AUTH_VALID_BEFORE_SEC),
    nonce,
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
      nonce: nonce as `0x${string}`,
    },
  });
  return { signature, authorization };
}

async function insertPending(
  db: TestDb,
  id: string,
  listingSuffix: string,
  secrets = mintApprovalInsertSecrets(),
) {
  const payTo = DEFAULT_PAY_TO;
  await insertApprovalRequest(db, {
    id,
    status: "pending",
    listingUrl: `https://api.example.org/${listingSuffix}`,
    method: "GET",
    network: TERMS_BASE_NETWORK,
    asset: BASE_USDC,
    amount: "10000",
    payTo,
    resource: { url: `https://api.example.org/${listingSuffix}` },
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
    eip3009Nonce: secrets.eip3009Nonce,
    retrievalTokenSha256: secrets.retrievalTokenSha256,
  });
  return secrets;
}

async function signPendingRow(db: TestDb, id: string) {
  const row = await getApprovalById(db, id);
  assert.ok(row?.eip3009Nonce);
  const actionToken = await issueApprovalActionToken(db, id);
  assert.ok(actionToken);
  const nowSec = Math.floor(Date.now() / 1000);
  const { signature, authorization } = await signEip3009(PAY_ACCOUNT, row.payTo, row.amount, row.eip3009Nonce, nowSec);
  return handleApprovalSign(db, id, { signature, authorization, action_token: actionToken }, EOA_CODE);
}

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
      await insertPending(db, id, "x");
      assert.ok(await getApprovalById(db, id));

      const first = await signPendingRow(db, id);
      assert.equal(first.code, "approved");

      const row = await getApprovalById(db, id);
      assert.ok(row?.eip3009Nonce);
      const nowSec = Math.floor(Date.now() / 1000);
      const { signature, authorization } = await signEip3009(
        PAY_ACCOUNT,
        row!.payTo,
        row!.amount,
        row!.eip3009Nonce!,
        nowSec,
      );
      const second = await handleApprovalSign(db, id, {
        signature,
        authorization,
        action_token: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      }, EOA_CODE);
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
        payTo: DEFAULT_PAY_TO,
        resource: { url: "https://api.example.org/y" },
        accepted: {
          scheme: "exact",
          network: TERMS_BASE_NETWORK,
          amount: "10000",
          asset: BASE_USDC,
          payTo: DEFAULT_PAY_TO,
        },
        x402Version: 2,
        recommendation: "ALLOW",
        checkAsOf: past,
        expiresAt: past,
      });
      const expiredRow = await getApprovalById(db, expiredId);
      assert.equal(expiredRow?.status, "expired");
    });

    await t.test("get_payment_approval returns header only once with retrieval_token", async () => {
      await db.execute(sql`TRUNCATE payment_approval_requests`);

      const id = "test-header-once";
      const secrets = await insertPending(db, id, "z");
      assert.equal((await signPendingRow(db, id)).code, "approved");
      assert.ok((await getApprovalById(db, id))?.paymentHeaderValue);

      const without = await getPaymentApproval(db, id);
      if (without === "missing") return;
      assert.equal(without.payment_header, null);

      const wrong = await getPaymentApproval(db, id, newRetrievalToken().token);
      if (wrong === "missing") return;
      assert.equal(wrong.payment_header, null);

      const first = await getPaymentApproval(db, id, secrets.retrievalToken);
      assert.notEqual(first, "missing");
      if (first === "missing") return;
      assert.ok(first.payment_header);
      assert.equal(first.payment_header?.value.length > 0, true);

      assert.equal(first.next_action.reason_code, "pay_seller_once");
      assert.equal(wrong.next_action.reason_code, "retrieval_token_required");

      // 2回目はヘッダが無いのでチェーンを読む（試験では偽の読み手）。行に残った payer と nonce で聞き、期限内は新しい承認へ進めない。
      const row = await getApprovalById(db, id);
      const nowSec = Math.floor(Date.now() / 1000);
      const askWith = (used: boolean, blockTimestamp: number) =>
        getPaymentApproval(db, id, secrets.retrievalToken, {
          readAuthorization: async (input) => {
            assert.equal(input.payer, PAY_ACCOUNT.address.toLowerCase());
            assert.equal(input.nonce, row?.eip3009Nonce);
            return { used, blockTimestamp };
          },
        });
      const second = await askWith(false, nowSec);
      if (second === "missing") return;
      assert.equal(second.payment_header, null);
      assert.equal(second.next_action.reason_code, "authorization_unused_live");
      const later = await askWith(false, nowSec + 3_600);
      assert.equal(later !== "missing" && later.next_action.mcp_tool, "request_payment_approval");
      const used = await askWith(true, nowSec + 3_600);
      assert.equal(used !== "missing" && used.next_action.reason_code, "authorization_used");
    });

    await t.test("record_url is the record page of the listing on Base with the same method", async () => {
      await db.execute(sql`TRUNCATE payment_approval_requests`);
      const url = "https://api.example.org/record-url-s1";
      await db.delete(schema.x402Endpoints).where(eq(schema.x402Endpoints.resourceUrl, url));
      const [ep] = await db
        .insert(schema.x402Endpoints)
        .values({ resourceKey: `GET ${url}`, resourceUrl: url, resourceId: resourceId("GET", url), method: "GET", network: TERMS_BASE_NETWORK, status: "active" })
        .returning();
      try {
        const id = "test-record-url";
        const secrets = await insertPending(db, id, "record-url-s1");
        assert.equal((await signPendingRow(db, id)).code, "approved");
        const out = await getPaymentApproval(db, id, secrets.retrievalToken);
        assert.ok(out !== "missing" && out.payment_header);
        assert.equal(out.record_url, `https://vet402.com/observatory/e/${ep!.id}`);
      } finally {
        await db.delete(schema.x402Endpoints).where(eq(schema.x402Endpoints.id, ep!.id));
      }
    });

    await t.test("same signature cannot approve a second pending id", async () => {
      await db.execute(sql`TRUNCATE payment_approval_requests`);
      const id1 = "test-replay-a";
      const id2 = "test-replay-b";
      await insertPending(db, id1, "a");
      await insertPending(db, id2, "b");

      const row1 = await getApprovalById(db, id1);
      assert.ok(row1?.eip3009Nonce);
      const action1 = await issueApprovalActionToken(db, id1);
      assert.ok(action1);
      const nowSec = Math.floor(Date.now() / 1000);
      const signed = await signEip3009(PAY_ACCOUNT, row1!.payTo, row1!.amount, row1!.eip3009Nonce!, nowSec);

      assert.equal(
        (await handleApprovalSign(db, id1, { ...signed, action_token: action1 }, EOA_CODE)).code,
        "approved",
      );

      const action2 = await issueApprovalActionToken(db, id2);
      assert.ok(action2);
      const replay = await handleApprovalSign(db, id2, { ...signed, action_token: action2 }, EOA_CODE);
      assert.equal(replay.code, "nonce_mismatch");
    });

    await t.test("EIP-7702 delegated wallet: wallet-check and sign both stop, row stays pending", async () => {
      await db.execute(sql`TRUNCATE payment_approval_requests`);
      const id = "test-approve-7702";
      await insertPending(db, id, "d7702");
      const row = await getApprovalById(db, id);
      assert.ok(row?.eip3009Nonce);
      const actionToken = await issueApprovalActionToken(db, id);
      assert.ok(actionToken);

      const pre = await handleApprovalWalletCheck(db, id, { address: PAY_ACCOUNT.address, action_token: actionToken }, DELEGATED_CODE);
      assert.equal(pre.status, 422);
      assert.equal(pre.code, "eip7702_delegated_wallet");
      const preEoa = await handleApprovalWalletCheck(db, id, { address: PAY_ACCOUNT.address, action_token: actionToken }, EOA_CODE);
      assert.equal(preEoa.code, "eoa");
      const preBadToken = await handleApprovalWalletCheck(
        db,
        id,
        { address: PAY_ACCOUNT.address, action_token: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" },
        EOA_CODE,
      );
      assert.equal(preBadToken.status, 403);

      const nowSec = Math.floor(Date.now() / 1000);
      const signed = await signEip3009(PAY_ACCOUNT, row!.payTo, row!.amount, row!.eip3009Nonce!, nowSec);
      const stopped = await handleApprovalSign(db, id, { ...signed, action_token: actionToken }, DELEGATED_CODE);
      assert.equal(stopped.code, "eip7702_delegated_wallet");
      const unreadable = await handleApprovalSign(db, id, { ...signed, action_token: actionToken }, {
        readWalletCode: async () => {
          throw new Error("rpc down");
        },
      });
      assert.equal(unreadable.status, 503);
      assert.equal(unreadable.code, "wallet_code_unreadable");
      const still = await getApprovalById(db, id);
      assert.equal(still?.status, "pending");
      assert.equal(still?.paymentHeaderValue ?? null, null);
    });

    await t.test("wallet-check refuses a row that is no longer pending", async () => {
      await db.execute(sql`TRUNCATE payment_approval_requests`);
      const id = "test-wallet-check-not-pending";
      await insertPending(db, id, "np");
      const actionToken = await issueApprovalActionToken(db, id);
      assert.ok(actionToken);
      const rejected = await handleApprovalReject(db, id, { action_token: actionToken });
      assert.equal(rejected.code, "rejected");
      const res = await handleApprovalWalletCheck(db, id, { address: PAY_ACCOUNT.address, action_token: actionToken }, EOA_CODE);
      assert.equal(res.status, 409);
      assert.equal(res.code, "not_pending");
    });

    await t.test("reject requires action token and vet402 Origin", async () => {
      await db.execute(sql`TRUNCATE payment_approval_requests`);
      const id = "test-reject-guard";
      await insertPending(db, id, "reject");

      const noToken = await handleApprovalReject(db, id, {});
      assert.equal(noToken.status, 403);

      const badToken = await handleApprovalReject(db, id, { action_token: newRetrievalToken().token });
      assert.equal(badToken.status, 403);

      const actionToken = await issueApprovalActionToken(db, id);
      assert.ok(actionToken);

      const ok = await handleApprovalReject(db, id, { action_token: actionToken });
      assert.equal(ok.status, 200);
      assert.equal((await getApprovalById(db, id))?.status, "rejected");
    });

    await t.test("takePaymentHeader is single-use", async () => {
      await db.execute(sql`TRUNCATE payment_approval_requests`);
      const id = "test-take-header";
      const payTo = DEFAULT_PAY_TO;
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