// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/protect-ssrf-redirect-size.test.ts
import { after, test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign as edSign } from "node:crypto";
import { createRequire } from "node:module";
import {
  DEFAULT_PROTECT_AFFILIATED_LIST_URL,
  affiliatedListSha256Url,
  buildAffiliatedListsState,
} from "@/lib/protect/affiliated-lists";
import { loadProtectRegistry, resetProtectRegistryCacheForTests, REGISTRY_SNAPSHOT_TYPE } from "@/lib/protect/registry-snapshot";
import { readFeedbackUri, FEEDBACK_URI_MAX_BYTES } from "@/lib/erc8004-check/feedback-uri";
import { jcsSerialize } from "@/lib/signing/jcs";
import { UnsafeTargetError } from "@/lib/net/safe-fetch";
import { fakeDns } from "./helpers/offline-net";

// 名前引きを固定する（外の DNS に頼らない）。
after(fakeDns(["vet402.com"]));

const MAX_BYTES = 256 * 1024;
const OVERSIZE_BYTES = 300 * 1024;
/** 登録の写しだけは 1 MiB まで（Protect がこの大きさまでと約束・2026-12-31）。 */
const REGISTRY_MAX_BYTES = 1_048_576;
const PUBLIC = "https://vet402.com";
const AFFILIATED_JSON = JSON.stringify({ addresses: [], paymentInfoHashes: [] });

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

function padJson(json: string, bytes: number): string {
  const current = Buffer.byteLength(json, "utf8");
  assert.ok(bytes >= current, "pad target must be at least the JSON size");
  JSON.parse(json);
  return json + " ".repeat(bytes - current);
}

function signedRegistrySnapshot(): string {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const body = {
    type: REGISTRY_SNAPSHOT_TYPE,
    asOf: Math.floor(Date.now() / 1000),
    items: [] as { origin: string; deliveryKey: string; declarations: unknown[] }[],
  };
  const sig = edSign(null, Buffer.from(jcsSerialize(body), "utf8"), privateKey).toString("hex");
  const der = publicKey.export({ format: "der", type: "spki" }) as Buffer;
  setEnv("PROTECT_REGISTRY_SNAPSHOT_PUBLIC_KEY", `0x${der.subarray(der.length - 32).toString("hex")}`);
  setEnv("PROTECT_REGISTRY_SNAPSHOT_JSON", undefined);
  setEnv("PROTECT_REGISTRY_SNAPSHOT_URL", `${PUBLIC}/registry.json`);
  resetProtectRegistryCacheForTests();
  return JSON.stringify({ ...body, signature: `0x${sig}` });
}

function hopOf(url: string): number {
  const hopMatch = new URL(url).pathname.match(/\/hop-(\d+)$/);
  return hopMatch ? Number(hopMatch[1]) : 0;
}

function redirectingFetch(
  finalBodyFor: (url: string) => string,
  hops: number,
  hits: { n: number },
  options: { redirectSha?: boolean } = {},
) {
  return async (url: string) => {
    hits.n += 1;
    const sha = url.endsWith(".sha256") || new URL(url).pathname.endsWith(".sha256");
    if (sha && options.redirectSha !== true) {
      return new Response(finalBodyFor(url), { status: 200, headers: { "content-type": "application/json" } });
    }
    const hop = hopOf(url);
    if (hop < hops) {
      return new Response(null, {
        status: 302,
        headers: { location: `${PUBLIC}/hop-${hop + 1}` },
      });
    }
    return new Response(finalBodyFor(url), { status: 200, headers: { "content-type": "application/json" } });
  };
}

function bodyFetch(bodyFor: (url: string) => string, hits: { n: number }) {
  return async (url: string) => {
    hits.n += 1;
    return new Response(bodyFor(url), { status: 200, headers: { "content-type": "application/json" } });
  };
}

function affiliatedFinalBody(url: string, json: string): string {
  if (url.endsWith(".sha256") || url === affiliatedListSha256Url(DEFAULT_PROTECT_AFFILIATED_LIST_URL)) {
    return `${createHash("sha256").update(json, "utf8").digest("hex")}\n`;
  }
  return json;
}

function installUndiciFetch(impl: (url: string) => Promise<Response>) {
  if (!originalUndiciFetch) originalUndiciFetch = undici.fetch;
  undici.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return impl(url);
  }) as typeof fetch;
}

function errorReason(error: unknown): string {
  if (error instanceof UnsafeTargetError) return error.reason;
  if (error instanceof Error) return error.message;
  return String(error);
}

test("affiliated-lists: 2 redirects and 256KiB valid JSON pass, 3 redirects and 300KiB valid JSON fail", async () => {
  setEnv("PROTECT_AFFILIATED_LIST_URL", DEFAULT_PROTECT_AFFILIATED_LIST_URL);

  const passRedirectHits = { n: 0 };
  const passRedirect = await buildAffiliatedListsState({
    fetchImpl: redirectingFetch((url) => affiliatedFinalBody(url, AFFILIATED_JSON), 2, passRedirectHits) as never,
  });
  assert.equal(passRedirect.ok, true);
  assert.equal(passRedirectHits.n >= 3, true);

  const rejectRedirectHits = { n: 0 };
  const rejectRedirect = await buildAffiliatedListsState({
    fetchImpl: redirectingFetch((url) => affiliatedFinalBody(url, AFFILIATED_JSON), 3, rejectRedirectHits) as never,
  });
  assert.equal(rejectRedirectHits.n > 0, true);
  assert.equal(rejectRedirect.ok, false);

  const atLimitJson = padJson(AFFILIATED_JSON, MAX_BYTES);
  const underHits = { n: 0 };
  const under = await buildAffiliatedListsState({
    fetchImpl: bodyFetch((url) => affiliatedFinalBody(url, atLimitJson), underHits) as never,
  });
  assert.equal(under.ok, true);

  const overJson = padJson(AFFILIATED_JSON, OVERSIZE_BYTES);
  const overHits = { n: 0 };
  const over = await buildAffiliatedListsState({
    fetchImpl: bodyFetch((url) => affiliatedFinalBody(url, overJson), overHits) as never,
  });
  assert.equal(overHits.n > 0, true);
  assert.equal(over.ok, false);
  assert.equal(Buffer.byteLength(overJson, "utf8") > MAX_BYTES, true);
  JSON.parse(overJson);
});

test("registry-snapshot: 2 redirects and 1MiB valid JSON pass, 3 redirects and 1MiB+1 valid JSON fail", async () => {
  const snapshot = signedRegistrySnapshot();

  const passRedirectHits = { n: 0 };
  installUndiciFetch(redirectingFetch(() => snapshot, 2, passRedirectHits));
  const passRedirect = await loadProtectRegistry();
  assert.equal(passRedirectHits.n >= 3, true, "registry-snapshot must use the mocked undici fetch");
  assert.equal(passRedirect.ok, true);

  resetProtectRegistryCacheForTests();
  const rejectRedirectHits = { n: 0 };
  installUndiciFetch(redirectingFetch(() => snapshot, 3, rejectRedirectHits));
  const rejectRedirect = await loadProtectRegistry();
  assert.equal(rejectRedirectHits.n > 0, true, "registry-snapshot must use the mocked undici fetch");
  assert.equal(rejectRedirect.ok, false);
  if (rejectRedirect.ok === false) assert.equal(rejectRedirect.reason, "unavailable");

  resetProtectRegistryCacheForTests();
  const atLimitJson = padJson(snapshot, REGISTRY_MAX_BYTES);
  const underHits = { n: 0 };
  installUndiciFetch(bodyFetch(() => atLimitJson, underHits));
  const under = await loadProtectRegistry();
  assert.equal(under.ok, true);

  resetProtectRegistryCacheForTests();
  const overJson = padJson(snapshot, REGISTRY_MAX_BYTES + 1);
  const overHits = { n: 0 };
  installUndiciFetch(bodyFetch(() => overJson, overHits));
  const over = await loadProtectRegistry();
  assert.equal(overHits.n > 0, true, "registry-snapshot must use the mocked undici fetch");
  assert.equal(over.ok, false);
  if (over.ok === false) assert.equal(over.reason, "unavailable");
  JSON.parse(overJson);
});

test("feedback-uri: 0 redirects and 256KiB valid JSON pass, 1 redirect and 300KiB valid JSON fail", async () => {
  const passHits = { n: 0 };
  installUndiciFetch(bodyFetch(() => '{"ok":true}', passHits));
  const passed = await readFeedbackUri(`${PUBLIC}/feedback.json`);
  assert.equal(passHits.n > 0, true, "feedback-uri must use the mocked undici fetch");
  assert.equal(passed.body, '{"ok":true}');

  const rejectRedirectHits = { n: 0 };
  installUndiciFetch(redirectingFetch(() => '{"ok":true}', 1, rejectRedirectHits));
  await assert.rejects(
    () => readFeedbackUri(`${PUBLIC}/feedback.json`),
    (error: unknown) => errorReason(error) === "too_many_redirects",
  );
  assert.equal(rejectRedirectHits.n > 0, true, "feedback-uri must use the mocked undici fetch");

  const underJson = padJson('{"ok":true}', FEEDBACK_URI_MAX_BYTES);
  const underHits = { n: 0 };
  installUndiciFetch(bodyFetch(() => underJson, underHits));
  const under = await readFeedbackUri(`${PUBLIC}/feedback.json`);
  assert.equal(under.body, underJson);

  const overJson = padJson('{"ok":true}', OVERSIZE_BYTES);
  const overHits = { n: 0 };
  installUndiciFetch(bodyFetch(() => overJson, overHits));
  await assert.rejects(
    () => readFeedbackUri(`${PUBLIC}/feedback.json`),
    (error: unknown) => errorReason(error) === "too_large",
  );
  assert.equal(overHits.n > 0, true, "feedback-uri must use the mocked undici fetch");
  JSON.parse(overJson);
});

test("affiliated sha sidecar URL stays on the same public host", () => {
  assert.equal(affiliatedListSha256Url(DEFAULT_PROTECT_AFFILIATED_LIST_URL).startsWith("https://"), true);
});
