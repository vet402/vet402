import assert from "node:assert/strict";
import { readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test, { afterEach, describe } from "node:test";
import { SELLER_HOST } from "./fixture.mjs";
import {
  BLOCK_HOST,
  PARALLEL_B_HOST,
  POST_HOST,
  REDIRECT_HOST,
  createSellerServer,
  createVet402Server,
  listen,
  registerSeller,
  clearSellerRoutes,
  routeFetch,
} from "./test-servers.mjs";

const __dir = dirname(fileURLToPath(import.meta.url));
const TEST_KEY =
  "0xac0974bec39a17e36ba4a6b4d079fd34351e71226c808120fadc1cc2fa885888";

const KNOWN_HOSTS = new Set([
  "vet402.com",
  "127.0.0.1",
  "localhost",
  SELLER_HOST,
  BLOCK_HOST,
  POST_HOST,
  REDIRECT_HOST,
  PARALLEL_B_HOST,
]);
const ALLOW_URL = `https://${SELLER_HOST}/seller`;
const BLOCK_URL = `https://${BLOCK_HOST}/seller`;
const POST_URL = `https://${POST_HOST}/api`;
const REDIRECT_ALLOW_TO_BLOCK = `https://${REDIRECT_HOST}/go`;
function extractReadmeSnippet() {
  const md = readFileSync(join(__dir, "..", "README.md"), "utf8");
  const at = md.indexOf("## Check a seller with vet402 before mppx signs");
  assert.ok(at >= 0, "README mppx section");
  const match = md.slice(at).match(/```javascript\n([\s\S]*?)```/);
  assert.ok(match, "README mppx javascript block");
  return match[1].replace(/\r\n/g, "\n").trimEnd();
}

function substituteBody({ sellerUrl, rawFetch, strict, fetchLine }) {
  let code = extractReadmeSnippet()
    .replaceAll("PAYER_KEY", JSON.stringify(TEST_KEY))
    .replaceAll("SELLER_URL", JSON.stringify(sellerUrl));
  const swap = (from, to) => {
    assert.ok(code.includes(from), `README must contain: ${from}`);
    code = code.replace(from, to);
  };
  if (rawFetch) swap("fetch: fetchWithVet402", "fetch");
  if (strict) swap('check.recommendation === "BLOCK"', 'check.recommendation !== "ALLOW" || check.degraded');
  if (fetchLine) code = fetchLine + "\n" + code;
  return code;
}

function offlineTempoBody(codeBody) {
  return codeBody.replace(
    "tempo({ account, expectedChainId: 4217 })",
    "tempo({ account, expectedChainId: 4217, getClient: () => __mockTempo(account) })",
  );
}

function readmeSnippetForCompile(snippet) {
  return snippet.replace(
    'import { privateKeyToAccount } from "viem/accounts";',
    'import { privateKeyToAccount as __pka } from "viem/accounts";',
  );
}

async function compileReadmeModule(codeBody, exportsLine = "export { __signCount };") {
  const tmp = join(__dir, `.readme-run-${randomUUID()}.mjs`);
  const src = `import { mockTempoWalletClient as __mockTempo } from "./mock-tempo-client.mjs";
let __signCount = 0;
const privateKeyToAccount = (key) => {
  const account = __pka(key);
  return {
    ...account,
    signTransaction: async (...args) => {
      __signCount += 1;
      return account.signTransaction(...args);
    },
    signTypedData: async (...args) => {
      __signCount += 1;
      return account.signTypedData(...args);
    },
  };
};
${offlineTempoBody(readmeSnippetForCompile(codeBody))}
${exportsLine}
`;
  writeFileSync(tmp, src, "utf8");
  try {
    return await import(pathToFileURL(tmp).href);
  } finally {
    try {
      unlinkSync(tmp);
    } catch {
      // parallel imports may already remove the file
    }
  }
}

async function runReadmePay(opts) {
  let body = substituteBody(opts);
  if (opts.method === "POST") {
    body = body.replace(
      /await mppx\.fetch\((".*?")\);/,
      `await mppx.fetch($1, { method: "POST", body: ${JSON.stringify(opts.body ?? "{}")} });`,
    );
  }
  let error = "";
  let mod;
  try {
    mod = await compileReadmeModule(body);
  } catch (e) {
    error = String(e?.message ?? e);
    return { signCount: 0, error };
  }
  return { signCount: mod.__signCount ?? 0, error };
}

const openEnvs = new Set();
afterEach(async () => {
  for (const env of openEnvs) await env.close();
});

async function setupEnv({ vet402Mode = "ALLOW", vet402Up = true, sellers }) {
  clearSellerRoutes();
  const opened = [];
  for (const spec of sellers) {
    const seller = createSellerServer(spec);
    const port = await listen(seller.server);
    registerSeller(port, spec.host);
    opened.push(seller);
  }
  let vetSrv = null;
  let vet402ApiBase = "http://127.0.0.1:9/api/v1";
  let vetState = { hits: 0 };
  if (vet402Up) {
    vetSrv = createVet402Server(vet402Mode);
    vetState = vetSrv.state;
    const vetPort = await listen(vetSrv.server);
    vet402ApiBase = `http://127.0.0.1:${vetPort}/api/v1`;
  }
  const realFetch = globalThis.fetch;
  const routed = routeFetch(realFetch, vet402ApiBase);
  const outside = [];
  const wrapped = (input, init) => {
    const raw = input instanceof Request ? input.url : String(input);
    const host = new URL(raw).hostname;
    if (!KNOWN_HOSTS.has(host)) {
      outside.push(host);
      throw new Error(`offline test tried to reach ${host}`);
    }
    return routed(input, init);
  };
  globalThis.fetch = wrapped;
  const env = {
    vetState,
    async close() {
      if (!openEnvs.delete(env)) return;
      if (globalThis.fetch === wrapped) globalThis.fetch = realFetch;
      assert.deepEqual(outside, []);
      for (const s of opened) {
        await new Promise((r) => s.server.close(r));
      }
      if (vetSrv) await new Promise((r) => vetSrv.server.close(r));
    },
  };
  openEnvs.add(env);
  return env;
}

function sellerSpecForUrl(url, method = "GET") {
  const u = new URL(url);
  return { host: u.hostname, path: u.pathname, method };
}

let serialDepth = 0;

function payTest(name, { sellerUrl = ALLOW_URL, vet402Mode = "ALLOW", vet402Up = true, signs, expectError, rawFetch, strict, method, extraSellers = [], sellers }) {
  test(name, async () => {
    assert.equal(serialDepth, 0, `tests overlapped before ${name}`);
    serialDepth += 1;
    try {
    const host = new URL(sellerUrl).hostname;
    const modes =
      typeof vet402Mode === "object"
        ? vet402Mode
        : { [host]: vet402Mode, default: vet402Mode };
    const env = await setupEnv({
      vet402Mode: modes,
      vet402Up,
      sellers: sellers ? sellers() : [...extraSellers, sellerSpecForUrl(sellerUrl, method ?? "GET")],
    });
    const r = await runReadmePay({
      sellerUrl,
      rawFetch,
      strict,
      method,
    });
    await env.close();
    assert.equal(r.signCount, signs, `signCount err=${r.error}`);
    if (expectError) assert.match(r.error, expectError);
    else assert.equal(r.error, "");
    } finally {
      serialDepth -= 1;
    }
  });
}

describe("mppx readme", { concurrency: 1 }, () => {
  test("offline harness refuses vet402.com robots.txt before the network", async () => {
    const env = await setupEnv({ sellers: [sellerSpecForUrl(ALLOW_URL)] });
    await assert.rejects(
      () => globalThis.fetch("https://vet402.com/robots.txt"),
      /offline test refused https:\/\/vet402\.com\/robots\.txt/,
    );
    await env.close();
  });

  test("offline harness refuses unregistered .example sellers before the network", async () => {
    const env = await setupEnv({ sellers: [sellerSpecForUrl(ALLOW_URL)] });
    await assert.rejects(
      () => globalThis.fetch(`https://${PARALLEL_B_HOST}/seller`),
      /offline test has no local seller for/,
    );
    await env.close();
  });

  test("offline harness refuses redirects to hosts with no local seller", async () => {
    const env = await setupEnv({
      vet402Mode: "ALLOW",
      sellers: [
        {
          host: REDIRECT_HOST,
          path: "/away",
          redirectTo: "https://nowhere-unregistered.example/x",
        },
      ],
    });
    await assert.rejects(
      () => globalThis.fetch(`https://${REDIRECT_HOST}/away`),
      /offline test refused redirect to/,
    );
    await env.close();
  });

  test("broken README import fails at compile time", async () => {
    const bad = extractReadmeSnippet().replace('"mppx/client"', '"mppx/client-typo"');
    await assert.rejects(
      () => compileReadmeModule(bad),
      /client-typo|ERR_PACKAGE_PATH_NOT_EXPORTED|ERR_MODULE_NOT_FOUND|Cannot find package/,
    );
  });

  payTest("ALLOW signs once", { signs: 1 });
  payTest("BLOCK refuses before sign", {
  sellerUrl: BLOCK_URL,
  vet402Mode: "BLOCK",
  signs: 0,
  expectError: /BLOCK.*l1_paid_not_delivered/,
});
  payTest("WARN signs once by default", { vet402Mode: "WARN", signs: 1 });
  payTest("strict condition stops WARN before sign", {
  vet402Mode: "WARN",
  strict: true,
  signs: 0,
  expectError: /WARN/,
});
  payTest("unlisted allows signing", { vet402Mode: "UNLISTED", signs: 1 });
  payTest("strict condition stops a URL with no record", {
  vet402Mode: "UNLISTED",
  strict: true,
  signs: 0,
  expectError: /vet402: no answer/,
});
  payTest("strict condition still pays on ALLOW", { strict: true, signs: 1 });
  payTest("redirect from an ALLOW URL to a BLOCK seller stops before sign", {
  sellerUrl: REDIRECT_ALLOW_TO_BLOCK,
  vet402Mode: { [REDIRECT_HOST]: "ALLOW", [BLOCK_HOST]: "BLOCK", default: "ALLOW" },
  signs: 0,
  expectError: /BLOCK/,
  sellers: () => [{ host: REDIRECT_HOST, path: "/go", redirectTo: BLOCK_URL }, sellerSpecForUrl(BLOCK_URL)],
});
  payTest("vet402 unreachable allows signing by default", {
  vet402Up: false,
  signs: 1,
});
  payTest("vet402 unreachable strict refuses", {
  vet402Up: false,
  strict: true,
  signs: 0,
  expectError: /vet402: no answer/,
});
  payTest("a vet402 that never answers does not hold the payment", { vet402Mode: "HANG", signs: 1 });
  payTest("strict condition stops when vet402 never answers", {
  vet402Mode: "HANG",
  strict: true,
  signs: 0,
  expectError: /vet402: no answer/,
});
  payTest("POST seller passes method to vet402", {
  sellerUrl: POST_URL,
  method: "POST",
  signs: 1,
  extraSellers: [{ host: POST_HOST, path: "/api", method: "POST" }],
});

  payTest("localhost seller pays while vet402 would BLOCK a public seller", {
    sellerUrl: "http://localhost/seller",
    vet402Mode: "BLOCK",
    signs: 1,
    sellers: () => [{ host: "localhost", path: "/seller", method: "GET" }],
  });

  test("closed port 9 fails fast", async () => {
  const env = await setupEnv({
    vet402Up: false,
    sellers: [sellerSpecForUrl(ALLOW_URL)],
  });
  const t0 = performance.now();
  const r = await runReadmePay({ sellerUrl: ALLOW_URL });
  const secs = (performance.now() - t0) / 1000;
  await env.close();
  assert.equal(r.signCount, 1);
  assert.equal(r.error, "");
  assert.ok(secs < 3, `elapsed ${secs}s`);
  });

  test("one Mppx ALLOW then BLOCK then ALLOW signs 1 1 2", async () => {
  const env = await setupEnv({
    vet402Mode: { [SELLER_HOST]: "ALLOW", [BLOCK_HOST]: "BLOCK" },
    sellers: [sellerSpecForUrl(ALLOW_URL), sellerSpecForUrl(BLOCK_URL)],
  });
  const body = substituteBody({ sellerUrl: ALLOW_URL }) + `
export const signs = [__signCount];
let blocked = "";
try { await mppx.fetch(${JSON.stringify(BLOCK_URL)}); } catch (e) { blocked = e.message; }
signs.push(__signCount);
await mppx.fetch(${JSON.stringify(ALLOW_URL)});
signs.push(__signCount);`;
  const mod = await compileReadmeModule(body, "export { blocked };");
  await env.close();
  assert.deepEqual(mod.signs, [1, 1, 2]);
  assert.match(mod.blocked, /BLOCK.*l1_paid_not_delivered/);
  });

  test("without vet402 wrapper BLOCK seller would sign", async () => {
  const env = await setupEnv({
    vet402Mode: { [BLOCK_HOST]: "BLOCK" },
    sellers: [sellerSpecForUrl(BLOCK_URL)],
  });
  const r = await runReadmePay({
    sellerUrl: BLOCK_URL,
    rawFetch: true,
  });
  await env.close();
  assert.ok(r.signCount >= 1);
  });

  payTest("degraded ALLOW continues by default", { vet402Mode: "DEGRADED", signs: 1 });
  payTest("strict condition stops a degraded ALLOW", { vet402Mode: "DEGRADED", strict: true, signs: 0, expectError: /vet402/ });
  payTest("vet402 limit answer continues by default", { vet402Mode: "LIMIT", signs: 1 });
  payTest("strict condition stops on a vet402 limit answer", { vet402Mode: "LIMIT", strict: true, signs: 0, expectError: /vet402/ });

  for (const [name, input] of [
  ["string and init", `${JSON.stringify(POST_URL)}, { method: "POST", body: "{}" }`],
  ["Request", `new Request(${JSON.stringify(POST_URL)}, { method: "POST", body: "{}" })`],
]) {
  test(`vet402 is asked about the paid URL, method and network (${name})`, async () => {
    const env = await setupEnv({
      vet402Mode: "BLOCK",
      sellers: [{ host: POST_HOST, path: "/api", method: "POST" }],
    });
    const body = extractReadmeSnippet()
      .replaceAll("PAYER_KEY", JSON.stringify(TEST_KEY))
      .replace("mppx.fetch(SELLER_URL)", `mppx.fetch(${input}).catch((e) => e.message)`);
    const mod = await compileReadmeModule(body, "export { __signCount, res };");
    assert.match(String(mod.res), /BLOCK.*l1_paid_not_delivered/);
    assert.equal(mod.__signCount, 0);
    assert.deepEqual(env.vetState.asked, [[POST_URL, "POST", "eip155:4217"]]);
    await env.close();
  });
  }

  test("a 402 without response.url is looked up by the request URL", async () => {
  const env = await setupEnv({ vet402Mode: "BLOCK", sellers: [sellerSpecForUrl(BLOCK_URL)] });
  const routed = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const res = await routed(input, init);
    if (res.status === 402) Object.defineProperty(res, "url", { value: "" });
    return res;
  };
  const r = await runReadmePay({ sellerUrl: BLOCK_URL });
  assert.equal(r.signCount, 0);
  assert.match(r.error, /BLOCK/);
  assert.equal(env.vetState.asked[0][0], BLOCK_URL);
  await env.close();
  });

  test("402 body readable after vet402 check", async () => {
  const env = await setupEnv({ sellers: [sellerSpecForUrl(ALLOW_URL)] });
  const sellerJson = JSON.stringify(ALLOW_URL);
  const body = extractReadmeSnippet()
    .replaceAll("PAYER_KEY", JSON.stringify(TEST_KEY))
    .replaceAll("SELLER_URL", sellerJson)
    .replace(
      /const mppx = Mppx\.create\([\s\S]*?\);\nconst res = await mppx\.fetch\([^)]+\);/,
      `const response = await fetchWithVet402(${sellerJson});\nconst bodyText = await response.text();`,
    );
  const mod = await compileReadmeModule(body, "export { bodyText };");
  await env.close();
  assert.match(mod.bodyText, /"mpp":true/);
  });
});