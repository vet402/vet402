// GET /.well-known/vet402-seller-plan lets vet402.com prove itself on /sellers/plan.
// The body is the env token only when it is exactly 64 lowercase hex chars.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import nextConfig from "../next.config";
import { proxy } from "@/proxy";
import { GET, dynamic } from "@/app/.well-known/vet402-seller-plan/route";
import { readExactSellerPlanToken } from "@/lib/billing/seller-plan-proof";
import {
  SELLER_PLAN_PATH,
  SELLER_PLAN_WELL_KNOWN_PATH,
  sellerPlanWellKnownUrl,
} from "@/lib/billing/seller-plan-terms";
import { handleSellerPlanProof, handleSellerPlanProofConfirm } from "@/lib/billing/seller-plan-core";
import { createMemorySellerPlanStore } from "@/lib/billing/seller-plan-memory";
import type { SellerPlanDeps } from "@/lib/billing/seller-plan-core";

const ROOT = process.cwd();
const TOKEN = "ab".repeat(32);
const OTHER = "cd".repeat(32);
const ENV = "SELLER_PLAN_SELF_PROOF_TOKEN";
const PATH = "/.well-known/vet402-seller-plan";
const T0 = Date.parse("2026-12-21T00:00:00.000Z");
const HOST = "vet402.com";

function withEnv<T>(value: string | undefined, fn: () => T | Promise<T>): Promise<T> {
  const previous = process.env[ENV];
  if (value === undefined) delete process.env[ENV];
  else process.env[ENV] = value;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (previous === undefined) delete process.env[ENV];
      else process.env[ENV] = previous;
    });
}

async function getProof(): Promise<Response> {
  return GET();
}

test("the well-known path constant matches the route this file serves", () => {
  assert.equal(SELLER_PLAN_WELL_KNOWN_PATH, PATH);
  assert.equal(dynamic, "force-dynamic");
});

describe("seller plan self-proof env", { concurrency: 1 }, () => {
  test("a 64-char lowercase hex env token is returned as the exact body", async () => {
    await withEnv(TOKEN, async () => {
      const res = await getProof();
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("content-type"), "text/plain; charset=utf-8");
      assert.equal(res.headers.get("cache-control"), "no-store");
      assert.equal(res.headers.get("location"), null);
      const body = await res.text();
      assert.equal(body, TOKEN);
      assert.equal(body.length, 64);
      assert.equal(body.includes("\n"), false);
    });
  });

  test("readExactSellerPlanToken accepts the live 200 body and rejects a trailing newline", async () => {
    await withEnv(TOKEN, async () => {
      const res = await getProof();
      assert.equal(await readExactSellerPlanToken(res), TOKEN);
    });
    assert.equal(await readExactSellerPlanToken(new Response(`${TOKEN}\n`, { status: 200 })), null);
  });

  const REJECTED: { name: string; value: string | undefined }[] = [
    { name: "unset", value: undefined },
    { name: "empty", value: "" },
    { name: "leading space", value: ` ${TOKEN}` },
    { name: "trailing space", value: `${TOKEN} ` },
    { name: "trailing newline", value: `${TOKEN}\n` },
    { name: "uppercase", value: TOKEN.toUpperCase() },
    { name: "mixed case", value: `Ab${TOKEN.slice(2)}` },
    { name: "too short", value: TOKEN.slice(0, 63) },
    { name: "too long", value: `${TOKEN}a` },
    { name: "non hex", value: `${TOKEN.slice(0, 63)}g` },
  ];

  for (const row of REJECTED) {
    test(`env ${row.name} is 404 with an empty body and no-store`, async () => {
      await withEnv(row.value, async () => {
        const res = await getProof();
        assert.equal(res.status, 404);
        assert.equal(res.headers.get("cache-control"), "no-store");
        assert.equal(res.headers.get("location"), null);
        assert.equal(await res.text(), "");
      });
    });
  }

  const TRAILING_LINE_TERMINATORS: { name: string; suffix: string }[] = [
    { name: "newline", suffix: "\n" },
    { name: "carriage return", suffix: "\r" },
    { name: "line separator", suffix: "\u2028" },
    { name: "paragraph separator", suffix: "\u2029" },
  ];

  for (const row of TRAILING_LINE_TERMINATORS) {
    test(`env token ending with ${row.name} is 404 with an empty body`, async () => {
      const value = `${TOKEN}${row.suffix}`;
      await withEnv(value, async () => {
        assert.equal(typeof process.env[ENV], "string");
        assert.equal(process.env[ENV]?.length, 65);
        const res = await getProof();
        assert.equal(res.status, 404);
        assert.equal(res.headers.get("cache-control"), "no-store");
        assert.equal(res.headers.get("location"), null);
        assert.equal(await res.text(), "");
      });
    });
  }

  test("the handler reads the env on every request", async () => {
    await withEnv(TOKEN, async () => {
      const first = await getProof();
      assert.equal(await first.text(), TOKEN);
      process.env[ENV] = OTHER;
      const second = await getProof();
      assert.equal(second.status, 200);
      assert.equal(await second.text(), OTHER);
      delete process.env[ENV];
      const third = await getProof();
      assert.equal(third.status, 404);
      assert.equal(await third.text(), "");
    });
  });

  test("the token value is not written to console", async () => {
    const methods = ["log", "info", "warn", "error", "debug"] as const;
    const originals = Object.fromEntries(methods.map((name) => [name, console[name]])) as Record<
      (typeof methods)[number],
      (...args: unknown[]) => void
    >;
    const seen: string[] = [];
    for (const name of methods) {
      console[name] = (...args: unknown[]) => {
        seen.push(args.map(String).join(" "));
      };
    }
    try {
      await withEnv(TOKEN, async () => {
        await (await getProof()).text();
      });
      await withEnv(` ${TOKEN}`, async () => {
        await (await getProof()).text();
      });
    } finally {
      for (const name of methods) console[name] = originals[name];
    }
    assert.equal(seen.some((line) => line.includes(TOKEN)), false);
  });

  const allowAllProofs = async (_key: string, limit: number) => ({
    allowed: true,
    limit,
    remaining: limit,
    resetAt: 0,
  });

  function proofDeps(): SellerPlanDeps {
    const clock = { ms: T0 };
    const store = createMemorySellerPlanStore({ now: () => clock.ms });
    return {
      store,
      nowMs: () => clock.ms,
      fetchImpl: async () => new Response("nope", { status: 404 }),
      rateLimit: allowAllProofs,
    };
  }

  function proofReq() {
    return new NextRequest(`https://vet402.com${SELLER_PLAN_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
    });
  }

  test("confirm succeeds when fetchImpl calls this route with the issued token", async () => {
    const deps = proofDeps();
    const issued = await handleSellerPlanProof(proofReq(), deps, { host: HOST });
    assert.equal(issued.status, 200);
    const body = (await issued.json()) as { token: string };
    assert.match(body.token, /^[0-9a-f]{64}$/);
    await withEnv(body.token, async () => {
      const confirmed = await handleSellerPlanProofConfirm(
        proofReq(),
        {
          ...deps,
          fetchImpl: async (url) => {
            assert.equal(url, sellerPlanWellKnownUrl(HOST));
            return GET();
          },
        },
        { host: HOST },
      );
      assert.equal(confirmed.status, 200, JSON.stringify(await confirmed.clone().json()));
      assert.equal(await deps.store.proven(HOST), true);
    });
  });

  test("confirm fails when the route answers 404", async () => {
    const deps = proofDeps();
    const issued = await handleSellerPlanProof(proofReq(), deps, { host: HOST });
    assert.equal(issued.status, 200);
    await withEnv(undefined, async () => {
      const confirmed = await handleSellerPlanProofConfirm(
        proofReq(),
        {
          ...deps,
          fetchImpl: async (url) => {
            assert.equal(url, sellerPlanWellKnownUrl(HOST));
            return GET();
          },
        },
        { host: HOST },
      );
      assert.equal(confirmed.status, 403);
      assert.equal(await deps.store.proven(HOST), false);
    });
  });
});

test("proxy lets the well-known path through without a redirect or rewrite", async () => {
  const res = await proxy(new NextRequest(`https://vet402.com${PATH}`));
  assert.equal(res.headers.get("location"), null);
  assert.equal(res.headers.get("x-middleware-rewrite"), null);
  assert.equal(res.headers.get("x-middleware-next"), "1");
});

test("rewrites and redirects do not claim this path, and there is no root middleware", async () => {
  const rewrites = await nextConfig.rewrites!();
  const list = Array.isArray(rewrites)
    ? rewrites
    : [...(rewrites.beforeFiles ?? []), ...(rewrites.afterFiles ?? []), ...(rewrites.fallback ?? [])];
  for (const rule of list) {
    assert.equal(String(rule.source).includes("vet402-seller-plan"), false, String(rule.source));
    assert.equal(String(rule.destination).includes("vet402-seller-plan"), false, String(rule.destination));
  }
  const redirects = await nextConfig.redirects!();
  for (const rule of redirects) {
    assert.equal(String(rule.source).includes("vet402-seller-plan"), false, String(rule.source));
  }
  assert.equal(existsSync(join(ROOT, "middleware.ts")), false);
  assert.equal(existsSync(join(ROOT, "src/middleware.ts")), false);
  assert.equal(existsSync(join(ROOT, "src/app/[...unmatched]/route.ts")), false);
  assert.equal(existsSync(join(ROOT, "src/app/api/[...unmatched]/route.ts")), true);
  const unmatched = readFileSync(join(ROOT, "src/app/api/[...unmatched]/route.ts"), "utf8");
  assert.equal(unmatched.includes("vet402-seller-plan"), false);
});
