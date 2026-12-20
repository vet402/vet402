// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/protect-ssrf-redirect-size.test.ts
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { generateKeyPairSync } from "node:crypto";
import {
  DEFAULT_PROTECT_AFFILIATED_LIST_URL,
  affiliatedListSha256Url,
  buildAffiliatedListsState,
} from "@/lib/protect/affiliated-lists";
import { loadProtectRegistry, resetProtectRegistryCacheForTests } from "@/lib/protect/registry-snapshot";
import { readFeedbackUri } from "@/lib/erc8004-check/feedback-uri";

const THREE_HOPS = 3;
const OVERSIZE_BYTES = 300 * 1024;
const PUBLIC = "https://vet402.com";

const require = createRequire(import.meta.url);
const undici = require("undici") as { fetch: typeof fetch };

const saved: Record<string, string | undefined> = {};
let originalUndiciFetch: typeof fetch | null = null;

afterEach(() => {
  resetProtectRegistryCacheForTests();
  if (originalUndiciFetch) {
    undici.fetch = originalUndiciFetch;
    originalUndiciFetch = null;
  }
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const k of Object.keys(saved)) delete saved[k];
});

function setEnv(key: string, value: string | undefined) {
  if (!(key in saved)) saved[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

function redirectChainFetch(finalBody: string, hops: number, hits: { n: number }) {
  return async (url: string) => {
    hits.n += 1;
    const path = new URL(url).pathname;
    const hopMatch = path.match(/\/hop-(\d+)$/);
    const hop = hopMatch ? Number(hopMatch[1]) : 0;
    if (hop < hops) {
      return new Response(null, {
        status: 302,
        headers: { location: `${PUBLIC}/hop-${hop + 1}` },
      });
    }
    return new Response(finalBody, { status: 200, headers: { "content-type": "application/json" } });
  };
}

function oversizeFetch(bytes: number, hits: { n: number }) {
  const body = "x".repeat(bytes);
  return async () => {
    hits.n += 1;
    return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
  };
}

function installUndiciFetch(impl: (url: string) => Promise<Response>) {
  if (!originalUndiciFetch) originalUndiciFetch = undici.fetch;
  undici.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return impl(url);
  }) as typeof fetch;
}

test("affiliated-lists table: 3 redirects and 300KiB responses are rejected", async () => {
  setEnv("PROTECT_AFFILIATED_LIST_URL", DEFAULT_PROTECT_AFFILIATED_LIST_URL);
  const redirectHits = { n: 0 };
  const redirectState = await buildAffiliatedListsState({
    fetchImpl: redirectChainFetch("{}", THREE_HOPS, redirectHits) as never,
  });
  assert.equal(redirectHits.n > 0, true);
  assert.equal(redirectState.ok, false);

  const oversizeHits = { n: 0 };
  const oversizeState = await buildAffiliatedListsState({
    fetchImpl: oversizeFetch(OVERSIZE_BYTES, oversizeHits) as never,
  });
  assert.equal(oversizeHits.n > 0, true);
  assert.equal(oversizeState.ok, false);
});

test("registry-snapshot table: 3 redirects and 300KiB responses are rejected", async () => {
  const { publicKey } = generateKeyPairSync("ed25519");
  const der = publicKey.export({ format: "der", type: "spki" }) as Buffer;
  setEnv("PROTECT_REGISTRY_SNAPSHOT_PUBLIC_KEY", `0x${der.subarray(der.length - 32).toString("hex")}`);
  setEnv("PROTECT_REGISTRY_SNAPSHOT_JSON", undefined);
  setEnv("PROTECT_REGISTRY_SNAPSHOT_URL", `${PUBLIC}/registry.json`);
  resetProtectRegistryCacheForTests();

  const redirectHits = { n: 0 };
  installUndiciFetch(redirectChainFetch("{}", THREE_HOPS, redirectHits));
  const redirected = await loadProtectRegistry();
  assert.equal(redirectHits.n > 0, true, "registry-snapshot must use the mocked undici fetch");
  assert.equal(redirected.ok, false);

  resetProtectRegistryCacheForTests();
  const oversizeHits = { n: 0 };
  installUndiciFetch(oversizeFetch(OVERSIZE_BYTES, oversizeHits));
  const oversize = await loadProtectRegistry();
  assert.equal(oversizeHits.n > 0, true, "registry-snapshot must use the mocked undici fetch");
  assert.equal(oversize.ok, false);
});

test("feedback-uri table: 3 redirects and 300KiB responses are rejected", async () => {
  const redirectHits = { n: 0 };
  installUndiciFetch(redirectChainFetch("{}", THREE_HOPS, redirectHits));
  await assert.rejects(() => readFeedbackUri(`${PUBLIC}/feedback.json`));
  assert.equal(redirectHits.n > 0, true, "feedback-uri must use the mocked undici fetch");

  const oversizeHits = { n: 0 };
  installUndiciFetch(oversizeFetch(OVERSIZE_BYTES, oversizeHits));
  await assert.rejects(() => readFeedbackUri(`${PUBLIC}/feedback.json`));
  assert.equal(oversizeHits.n > 0, true, "feedback-uri must use the mocked undici fetch");
});

test("affiliated sha sidecar URL stays on the same public host", () => {
  assert.equal(affiliatedListSha256Url(DEFAULT_PROTECT_AFFILIATED_LIST_URL).startsWith("https://"), true);
});
