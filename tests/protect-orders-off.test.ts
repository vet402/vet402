// npx tsx --test --test-force-exit tests/protect-orders-off.test.ts
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { __setDbForTests } from "@/lib/db/client";
import { protectOutcomesPublicEnabled } from "@/lib/protect-orders/config";
import { __resetAffiliatedCacheForTests } from "@/lib/protect/request-evidence";
import { loadProtectOrdersForHost } from "@/lib/protect-orders/load";
import SellerProtectOrdersSection from "@/components/site/sellers/SellerProtectOrdersSection";

const FLAG = "PROTECT_OUTCOMES_PUBLIC_ENABLED";

async function withFlag<T>(value: string | undefined, fn: () => Promise<T> | T): Promise<T> {
  const prev = process.env[FLAG];
  if (value === undefined) delete process.env[FLAG];
  else process.env[FLAG] = value;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env[FLAG];
    else process.env[FLAG] = prev;
  }
}

test("only a clear yes turns it on", async () => {
  for (const v of [undefined, "", "false", "0", "off", "no", "maybe"]) assert.equal(await withFlag(v, protectOutcomesPublicEnabled), false, String(v));
  for (const v of ["true", " TRUE ", "1", "on", "yes"]) assert.equal(await withFlag(v, protectOutcomesPublicEnabled), true, v);
});

test("off: no database read, no fetch of the own-address list, and the page section renders nothing", async () => {
  let reads = 0;
  const logged: string[] = [];
  const realFetch = globalThis.fetch;
  const realError = console.error;
  globalThis.fetch = (async () => { reads += 1; throw new Error("network"); }) as typeof fetch;
  __setDbForTests({ execute: async () => { reads += 1; return []; } } as never);
  try {
    await withFlag(undefined, async () => {
      assert.equal(await loadProtectOrdersForHost("shop.example"), null);
      assert.equal(await SellerProtectOrdersSection({ host: "shop.example" }), null);
    });
    assert.equal(reads, 0);
    // An address that is not https cannot be read, so asking for the list at all would log "own_list_unreadable".
    __resetAffiliatedCacheForTests();
    process.env.PROTECT_AFFILIATED_LIST_URL = "http://list.example";
    console.error = (...args: unknown[]) => void logged.push(args.join(" "));
    await withFlag("true", () => loadProtectOrdersForHost("shop.example"));
    assert.equal(reads, 1, "on, with no orders: one read");
    assert.deepEqual(logged, [], "on, with no orders: the own-address list is not asked for");
  } finally {
    console.error = realError;
    delete process.env.PROTECT_AFFILIATED_LIST_URL;
    __resetAffiliatedCacheForTests();
    globalThis.fetch = realFetch;
    __setDbForTests(null);
  }
});

test("on: a failed read leaves the section out and throws nothing", async () => {
  __setDbForTests({ execute: async () => { throw new Error("db down"); } } as never);
  try {
    assert.equal(await withFlag("true", () => loadProtectOrdersForHost("shop.example")), null);
  } finally {
    __setDbForTests(null);
  }
});

test("nothing that decides, ranks or draws a badge imports the orders", () => {
  const files = readdirSync(join(process.cwd(), "src"), { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f));
  const users = files.filter((f) => !f.startsWith("lib/protect-orders/") && readFileSync(join(process.cwd(), "src", f), "utf8").includes("lib/protect-orders/"));
  assert.deepEqual(users.sort(), ["components/site/sellers/SellerProtectOrdersSection.tsx", "lib/mcp/schemas.ts", "lib/mcp/tools.ts"]);
});
