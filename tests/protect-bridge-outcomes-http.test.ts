// TEST_DATABASE_URL required for route tests (except 413 without DB).
// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/protect-bridge-outcomes-http.test.ts
import { test, describe, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { NextRequest } from "next/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import {
  bodyForOutcomeSignature,
  type OrderOutcomeReport,
} from "@/lib/protect/outcome-report";
import { resetProtectBridgeJwksCacheForTests } from "@/lib/protect/bridge-ready";
import { BRIDGE } from "@/lib/protect/bridge-constants";

const TEST_DB = process.env.TEST_DATABASE_URL;
const API_KEY = "protect-bridge-test-key";
const KID = "protect-test-kid";

function jwkFromPrivate(privateKeyDer: Buffer, kid: string) {
  const pub = createPublicKey(createPrivateKey({ key: privateKeyDer, format: "der", type: "pkcs8" }));
  const jwk = pub.export({ format: "jwk" }) as { x: string };
  return {
    keys: [
      {
        kty: "OKP" as const,
        crv: "Ed25519" as const,
        x: jwk.x,
        kid,
        use: "sig" as const,
        alg: "EdDSA" as const,
        valid_from: null,
        valid_until: null,
      },
    ],
  };
}

function signReport(report: OrderOutcomeReport, privateKeyDer: Buffer): OrderOutcomeReport {
  const body = bodyForOutcomeSignature(report);
  const sig = sign(null, Buffer.from(body, "utf8"), createPrivateKey({ key: privateKeyDer, format: "der", type: "pkcs8" }));
  return { ...report, signature: `0x${sig.toString("hex")}` };
}

function baseReport(overrides: Partial<OrderOutcomeReport> = {}): OrderOutcomeReport {
  return {
    type: "protect_outcome.v1",
    idempotencyKey: "0x" + "11".repeat(32),
    paymentInfoHash: "0x" + "22".repeat(32),
    itemIndex: null,
    batchId: 0,
    lane: "lite",
    chain: "eip155:8453",
    token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
    receiver: "0x4444444444444444444444444444444444444444",
    origin: "seller.example",
    amount: "1000",
    verdict: "pass",
    reasonCodes: [],
    captureTxHash: null,
    voidTxHash: null,
    decidedAt: new Date().toISOString(),
    affiliated: false,
    keyId: KID,
    signature: "0x00",
    ...overrides,
  };
}

const savedEnv: Record<string, string | undefined> = {};

afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const k of Object.keys(savedEnv)) delete savedEnv[k];
  resetProtectBridgeJwksCacheForTests();
});

function setEnv(key: string, value: string | undefined) {
  if (!(key in savedEnv)) savedEnv[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

test("POST outcomes rejects body larger than 64 KiB with 413", async () => {
  setEnv("PROTECT_VET402_API_KEY", API_KEY);
  const { POST } = await import("@/app/api/v1/protect-bridge/outcomes/route");
  const req = new NextRequest("http://localhost/api/v1/protect-bridge/outcomes", {
    method: "POST",
    headers: {
      authorization: `Bearer ${API_KEY}`,
      "content-type": "application/json",
      "idempotency-key": "0x" + "aa".repeat(32),
    },
    body: "a".repeat(64 * 1024 + 1),
  });
  const res = await POST(req);
  assert.equal(res.status, 413);
  const body = (await res.json()) as { code: string };
  assert.equal(body.code, "E_PAYLOAD_TOO_LARGE");
});

if (!TEST_DB) {
  test("protect-bridge http (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  describe("protect-bridge outcomes HTTP", async () => {
    const { getDb } = await import("@/lib/db/client");

    async function setupDb() {
      process.env.DATABASE_URL = TEST_DB;
      setEnv("PROTECT_VET402_API_KEY", API_KEY);
      const db = getDb()!;
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS ip_rate_limits (
          bucket_key text PRIMARY KEY,
          count bigint NOT NULL DEFAULT 0,
          reset_at timestamptz NOT NULL
        )
      `);
      await db.execute(sql`DROP TABLE IF EXISTS protect_outcome_payers_internal CASCADE`);
      await db.execute(sql`DROP TABLE IF EXISTS funnel_events CASCADE`);
      await db.execute(sql`DROP TABLE IF EXISTS protect_outcomes CASCADE`);
      const sqlText = readFileSync(join(process.cwd(), "scripts/sql", "2026-12-18-protect-outcomes.sql"), "utf8");
      await db.execute(sql.raw(sqlText));
    }

    test("401 without bearer", async () => {
      const { privateKey } = generateKeyPairSync("ed25519");
      const der = privateKey.export({ format: "der", type: "pkcs8" }) as Buffer;
      await setupDb();
      setEnv("PROTECT_BRIDGE_PUBLIC_JWKS", JSON.stringify(jwkFromPrivate(der, KID)));
      resetProtectBridgeJwksCacheForTests();
      const { POST } = await import("@/app/api/v1/protect-bridge/outcomes/route");
      const req = new NextRequest("http://localhost/api/v1/protect-bridge/outcomes", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": "0x" + "bb".repeat(32) },
        body: "{}",
      });
      const res = await POST(req);
      assert.equal(res.status, 401);
    });

    test("401 on bad signature", async () => {
      const { privateKey } = generateKeyPairSync("ed25519");
      const der = privateKey.export({ format: "der", type: "pkcs8" }) as Buffer;
      await setupDb();
      setEnv("PROTECT_BRIDGE_PUBLIC_JWKS", JSON.stringify(jwkFromPrivate(der, KID)));
      resetProtectBridgeJwksCacheForTests();
      const { POST } = await import("@/app/api/v1/protect-bridge/outcomes/route");
      const report = baseReport({ idempotencyKey: "0x" + "cc".repeat(32) });
      const req = new NextRequest("http://localhost/api/v1/protect-bridge/outcomes", {
        method: "POST",
        headers: {
          authorization: `Bearer ${API_KEY}`,
          "content-type": "application/json",
          "idempotency-key": report.idempotencyKey,
        },
        body: JSON.stringify(report),
      });
      const res = await POST(req);
      assert.equal(res.status, 401);
      const j = (await res.json()) as { code: string };
      assert.equal(j.code, "E_SIGNATURE");
    });

    test("400 when decidedAt is older than outbox max age", async () => {
      const { privateKey } = generateKeyPairSync("ed25519");
      const der = privateKey.export({ format: "der", type: "pkcs8" }) as Buffer;
      await setupDb();
      setEnv("PROTECT_BRIDGE_PUBLIC_JWKS", JSON.stringify(jwkFromPrivate(der, KID)));
      resetProtectBridgeJwksCacheForTests();
      const { POST } = await import("@/app/api/v1/protect-bridge/outcomes/route");
      const old = new Date(Date.now() - (BRIDGE.outboxMaxAgeHours + 1) * 3600 * 1000).toISOString();
      let report = baseReport({ idempotencyKey: "0x" + "dd".repeat(32), decidedAt: old });
      report = signReport(report, der);
      const req = new NextRequest("http://localhost/api/v1/protect-bridge/outcomes", {
        method: "POST",
        headers: {
          authorization: `Bearer ${API_KEY}`,
          "content-type": "application/json",
          "idempotency-key": report.idempotencyKey,
        },
        body: JSON.stringify(report),
      });
      const res = await POST(req);
      assert.equal(res.status, 400);
    });

    test("401 when keyId does not match signing key", async () => {
      const { privateKey } = generateKeyPairSync("ed25519");
      const der = privateKey.export({ format: "der", type: "pkcs8" }) as Buffer;
      const other = generateKeyPairSync("ed25519");
      const otherDer = other.privateKey.export({ format: "der", type: "pkcs8" }) as Buffer;
      await setupDb();
      setEnv("PROTECT_BRIDGE_PUBLIC_JWKS", JSON.stringify(jwkFromPrivate(otherDer, "other-kid")));
      resetProtectBridgeJwksCacheForTests();
      const { POST } = await import("@/app/api/v1/protect-bridge/outcomes/route");
      let report = baseReport({ idempotencyKey: "0x" + "ee".repeat(32), keyId: KID });
      report = signReport(report, der);
      const req = new NextRequest("http://localhost/api/v1/protect-bridge/outcomes", {
        method: "POST",
        headers: {
          authorization: `Bearer ${API_KEY}`,
          "content-type": "application/json",
          "idempotency-key": report.idempotencyKey,
        },
        body: JSON.stringify(report),
      });
      const res = await POST(req);
      assert.equal(res.status, 401);
    });
  });
}