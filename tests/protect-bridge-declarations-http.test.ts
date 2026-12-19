// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/protect-bridge-declarations-http.test.ts
import { test, describe, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { NextRequest } from "next/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { resetProtectBridgeJwksCacheForTests } from "@/lib/protect/bridge-ready";
import {
  bodyForDeclarationRegistrationSignature,
  type ProtectDeclarationRegistration,
} from "@/lib/protect/declaration-registration";
import { sha256SchemaDocument } from "@/lib/protect/declaration-acceptance-v2";

const TEST_DB = process.env.TEST_DATABASE_URL;
const API_KEY = "protect-bridge-decl-test-key";
const KID = "protect-decl-test-kid";

const jsonSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  additionalProperties: false,
  required: ["ok"],
  properties: { ok: { type: "boolean" } },
};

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

function signRegistration(
  report: Omit<ProtectDeclarationRegistration, "signature">,
  privateKeyDer: Buffer,
): ProtectDeclarationRegistration {
  const withSig = { ...report, signature: "0x00" } as ProtectDeclarationRegistration;
  const body = bodyForDeclarationRegistrationSignature(withSig);
  const sig = sign(null, Buffer.from(body, "utf8"), createPrivateKey({ key: privateKeyDer, format: "der", type: "pkcs8" }));
  return { ...report, signature: `0x${sig.toString("hex")}` };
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

test("POST declarations returns 503 when PROTECT_DECLARATION_V2_ENABLED is false", async () => {
  setEnv("PROTECT_VET402_API_KEY", API_KEY);
  setEnv("PROTECT_DECLARATION_V2_ENABLED", "false");
  const { POST } = await import("@/app/api/v1/protect-bridge/declarations/route");
  const req = new NextRequest("http://localhost/api/v1/protect-bridge/declarations", {
    method: "POST",
    headers: { authorization: `Bearer ${API_KEY}`, "content-type": "application/json" },
    body: "{}",
  });
  const res = await POST(req);
  assert.equal(res.status, 503);
});

if (!TEST_DB) {
  test("protect-bridge declarations http (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  describe("protect-bridge declarations HTTP", async () => {
    const { privateKey } = generateKeyPairSync("ed25519");
    const privateKeyDer = privateKey.export({ format: "der", type: "pkcs8" }) as Buffer;
    const jwks = JSON.stringify(jwkFromPrivate(privateKeyDer, KID));
    const schemaHash = sha256SchemaDocument(jsonSchema);

    test("E_INVALID_DECLARATION when minBytes > maxBytes", async () => {
      setEnv("DATABASE_URL", TEST_DB);
      setEnv("PROTECT_VET402_API_KEY", API_KEY);
      setEnv("PROTECT_BRIDGE_PUBLIC_JWKS", jwks);
      setEnv("PROTECT_DECLARATION_V2_ENABLED", "true");
      const { getDb } = await import("@/lib/db/client");
      const db = getDb()!;
      const sqlFile = readFileSync(join(process.cwd(), "scripts/sql/2026-12-19-protect-declarations.sql"), "utf8");
      await db.execute(sql.raw(sqlFile));

      const base = {
        type: "protect_declaration_registration.v1" as const,
        idempotencyKey: "0x" + "33".repeat(32),
        origin: "decl-seller.example",
        declarationHash: "0x" + "44".repeat(32),
        acceptance: {
          jsonSchemaSha256: schemaHash,
          minBytes: 500,
          maxBytes: 100,
          requiredKeys: ["ok"],
        },
        jsonSchema,
        keyId: KID,
      };
      const signed = signRegistration(base, privateKeyDer);
      const { POST } = await import("@/app/api/v1/protect-bridge/declarations/route");
      const req = new NextRequest("http://localhost/api/v1/protect-bridge/declarations", {
        method: "POST",
        headers: {
          authorization: `Bearer ${API_KEY}`,
          "content-type": "application/json",
          "idempotency-key": signed.idempotencyKey,
        },
        body: JSON.stringify(signed),
      });
      const res = await POST(req);
      assert.equal(res.status, 400);
      const body = (await res.json()) as { code: string };
      assert.equal(body.code, "E_INVALID_DECLARATION");
    });

    test("happy path registration and evaluate", async () => {
      setEnv("DATABASE_URL", TEST_DB);
      setEnv("PROTECT_VET402_API_KEY", API_KEY);
      setEnv("PROTECT_BRIDGE_PUBLIC_JWKS", jwks);
      setEnv("PROTECT_DECLARATION_V2_ENABLED", "true");
      const idem = "0x" + "55".repeat(32);
      const base = {
        type: "protect_declaration_registration.v1" as const,
        idempotencyKey: idem,
        origin: "decl-seller2.example",
        declarationHash: "0x" + "66".repeat(32),
        acceptance: {
          jsonSchemaSha256: schemaHash,
          minBytes: 1,
          maxBytes: 10_000,
          requiredKeys: ["ok"],
        },
        jsonSchema,
        keyId: KID,
      };
      const signed = signRegistration(base, privateKeyDer);
      const { POST: postDecl } = await import("@/app/api/v1/protect-bridge/declarations/route");
      const regRes = await postDecl(
        new NextRequest("http://localhost/api/v1/protect-bridge/declarations", {
          method: "POST",
          headers: {
            authorization: `Bearer ${API_KEY}`,
            "content-type": "application/json",
            "idempotency-key": idem,
          },
          body: JSON.stringify(signed),
        }),
      );
      assert.equal(regRes.status, 200);

      const { POST: postEval } = await import("@/app/api/v1/protect-bridge/declaration-evaluate/route");
      const evalRes = await postEval(
        new NextRequest("http://localhost/api/v1/protect-bridge/declaration-evaluate", {
          method: "POST",
          headers: { authorization: `Bearer ${API_KEY}`, "content-type": "application/json" },
          body: JSON.stringify({
            origin: base.origin,
            declarationHash: base.declarationHash,
            observedAt: 1_700_000_000,
            responseBytes: 20,
            bodyJson: { ok: true },
            hasBodyRevealProof: true,
            zktls: null,
          }),
        }),
      );
      assert.equal(evalRes.status, 200);
      const evalBody = (await evalRes.json()) as { pass: boolean; violations: string[] };
      assert.equal(evalBody.pass, true);
      assert.deepEqual(evalBody.violations, []);
    });

    test("declaration-evaluate returns 404 for unknown registration", async () => {
      setEnv("DATABASE_URL", TEST_DB);
      setEnv("PROTECT_VET402_API_KEY", API_KEY);
      setEnv("PROTECT_BRIDGE_PUBLIC_JWKS", jwks);
      setEnv("PROTECT_DECLARATION_V2_ENABLED", "true");
      const { POST: postEval } = await import("@/app/api/v1/protect-bridge/declaration-evaluate/route");
      const evalRes = await postEval(
        new NextRequest("http://localhost/api/v1/protect-bridge/declaration-evaluate", {
          method: "POST",
          headers: { authorization: `Bearer ${API_KEY}`, "content-type": "application/json" },
          body: JSON.stringify({
            origin: "missing-seller.example",
            declarationHash: "0x" + "77".repeat(32),
            observedAt: 1_700_000_000,
            responseBytes: 20,
            bodyJson: { ok: true },
            hasBodyRevealProof: true,
            zktls: null,
          }),
        }),
      );
      assert.equal(evalRes.status, 404);
      const body = (await evalRes.json()) as { code: string };
      assert.equal(body.code, "E_BAD_REQUEST");
    });
  });
}