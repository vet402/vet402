import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const INDEX = pathToFileURL(resolve(here, "../dist/index.js")).href;
const REGISTER = pathToFileURL(resolve(here, "../dist/register.js")).href;

const API = "https://api.vet402.test/api/v1";
const RESOURCE_ID = "a".repeat(64);
const SELLER = "https://seller.test/resource";

const guard = await import("../dist/vet402-guard.js");
const { urlForVet402Lookup } = await import("../dist/vet402-resource-check.js");

/** One fake fetch for both the vet402 API and the downstream sellers. Records every URL. */
function fakeNetwork(decisionBody, resolveReply) {
  const calls = [];
  const fn = async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push(url);
    if (url.startsWith(`${API}/resolve`)) {
      await new Promise((r) => setTimeout(r, 5));
      if (resolveReply) return resolveReply();
      return Response.json({ resource: { resource_id: RESOURCE_ID } });
    }
    if (url.startsWith(`${API}/resources/`)) return Response.json(decisionBody);
    return new Response("downstream", { status: 200 });
  };
  return { fn, calls };
}

async function withGuard(env, decisionBody, run, resolveReply) {
  const keys = ["VET402_GUARD", "VET402_GUARD_MODE", "VET402_API_URL"];
  const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  const origFetch = globalThis.fetch;
  const net = fakeNetwork(decisionBody, resolveReply);
  for (const k of keys) delete process.env[k];
  Object.assign(process.env, { VET402_API_URL: API }, env);
  guard.__vet402GuardTestReset();
  globalThis.fetch = net.fn;
  try {
    guard.installVet402Guard();
    await run(net);
  } finally {
    guard.__vet402GuardTestReset();
    globalThis.fetch = origFetch;
    for (const k of keys) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  }
}

const BLOCK = { recommendation: "BLOCK", reason_codes: ["payee_recommendation_block"], rules_version: "r1", degraded: false };
const ALLOW = { recommendation: "ALLOW", reason_codes: [], degraded: false };

test("VET402_GUARD unset: importing the SDK and the register entry leaves fetch untouched", () => {
  const script = `const f = globalThis.fetch; await import(${JSON.stringify(INDEX)}); await import(${JSON.stringify(REGISTER)}); process.stdout.write(String(globalThis.fetch === f));`;
  const env = { ...process.env };
  delete env.VET402_GUARD;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "true");
});

test("VET402_GUARD=true: importing the SDK wraps fetch", () => {
  const script = `const f = globalThis.fetch; await import(${JSON.stringify(INDEX)}); process.stdout.write(String(globalThis.fetch === f));`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    env: { ...process.env, VET402_GUARD: "true" },
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "false");
});

test("record mode (no VET402_GUARD_MODE): BLOCK is checked, the request still runs", async () => {
  await withGuard({ VET402_GUARD: "true" }, BLOCK, async (net) => {
    const res = await globalThis.fetch(SELLER);
    assert.equal(await res.text(), "downstream");
    assert.ok(net.calls.some((u) => u.startsWith(`${API}/resolve`)));
    assert.equal(net.calls.at(-1), SELLER);
  });
});

for (const mode of ["Block", "strict", "true", ""]) {
  test(`VET402_GUARD_MODE=${JSON.stringify(mode)} records only`, async () => {
    await withGuard({ VET402_GUARD: "true", VET402_GUARD_MODE: mode }, BLOCK, async () => {
      const res = await globalThis.fetch(SELLER);
      assert.equal(res.status, 200);
    });
  });
}

test("VET402_GUARD_MODE=block refuses BLOCK before the request runs", async () => {
  await withGuard({ VET402_GUARD: "true", VET402_GUARD_MODE: "block" }, BLOCK, async (net) => {
    await assert.rejects(globalThis.fetch(SELLER), (err) => {
      assert.ok(err instanceof guard.Vet402GuardBlockedError);
      assert.equal(err.reasonCode, "payee_recommendation_block");
      return true;
    });
    assert.ok(!net.calls.includes(SELLER));
  });
});

test("VET402_GUARD_MODE=block lets ALLOW through", async () => {
  await withGuard({ VET402_GUARD: "true", VET402_GUARD_MODE: "block" }, ALLOW, async () => {
    const res = await globalThis.fetch(SELLER);
    assert.equal(res.status, 200);
  });
});

test("block mode never checks or blocks the vet402 API, localhost or private hosts", async () => {
  await withGuard({ VET402_GUARD: "true", VET402_GUARD_MODE: "block" }, BLOCK, async (net) => {
    for (const u of ["http://localhost:4318/v1/traces", "http://127.0.0.1:8080/x", "http://10.0.0.5/x", "http://[::1]:9000/x", `${API}/resolve?q=x`]) {
      const res = await globalThis.fetch(u);
      assert.equal(res.status, 200, u);
    }
    assert.ok(!net.calls.some((u) => u.includes("resolve?q=http")));
  });
});

test("two concurrent requests are both checked (no shared in-progress flag)", async () => {
  await withGuard({ VET402_GUARD: "true", VET402_GUARD_MODE: "block" }, BLOCK, async (net) => {
    const results = await Promise.allSettled([globalThis.fetch(SELLER), globalThis.fetch("https://other.test/r")]);
    assert.deepEqual(results.map((r) => r.status), ["rejected", "rejected"]);
    assert.equal(net.calls.filter((u) => u.startsWith(`${API}/resolve`)).length, 2);
    assert.ok(!net.calls.includes(SELLER));
  });
});

test("the URL sent to vet402 has no credentials, fragment or secret-like query", async () => {
  assert.equal(
    urlForVet402Lookup("https://u:p@seller.test/r?city=tokyo&api_key=SECRET&sig=0xabc&Token=t#frag"),
    "https://seller.test/r?city=tokyo",
  );
  await withGuard({ VET402_GUARD: "true" }, ALLOW, async (net) => {
    await globalThis.fetch("https://seller.test/r?city=tokyo&api_key=SECRET");
    const sent = net.calls.filter((u) => u.startsWith(API)).join(" ");
    assert.ok(!sent.includes("SECRET"), sent);
    assert.ok(sent.includes(encodeURIComponent("https://seller.test/r?city=tokyo")), sent);
  });
});

test("block mode passes a URL vet402 has no listing for (LLM API, trace exporter)", async () => {
  await withGuard(
    { VET402_GUARD: "true", VET402_GUARD_MODE: "block" },
    BLOCK,
    async (net) => {
      const res = await globalThis.fetch("https://api.llm.test/v1/chat");
      assert.equal(res.status, 200);
      assert.ok(!net.calls.some((u) => u.startsWith(`${API}/resources/`)));
    },
    () => Response.json({ resource: null, query: { kind: "url" } }),
  );
});

test("block mode refuses when resolve does not answer (503)", async () => {
  await withGuard(
    { VET402_GUARD: "true", VET402_GUARD_MODE: "block" },
    ALLOW,
    async (net) => {
      await assert.rejects(globalThis.fetch(SELLER), (err) => {
        assert.ok(err instanceof guard.Vet402GuardBlockedError);
        assert.equal(err.reasonCode, "evidence_unavailable");
        return true;
      });
      assert.ok(!net.calls.includes(SELLER));
    },
    () => Response.json({ error: "resolve_unavailable" }, { status: 503 }),
  );
});

test("block mode passes http:// and over-long URLs without asking vet402 (never listable)", async () => {
  await withGuard({ VET402_GUARD: "true", VET402_GUARD_MODE: "block" }, BLOCK, async (net) => {
    for (const u of ["http://collector.example:4318/v1/traces", `https://seller.test/${"a".repeat(2100)}`]) {
      const res = await globalThis.fetch(u);
      assert.equal(res.status, 200, u.slice(0, 60));
    }
    assert.ok(!net.calls.some((u) => u.startsWith(API)));
  });
});

test("block mode passes when resolve answers 400 (the server says it can never be a listing)", async () => {
  await withGuard(
    { VET402_GUARD: "true", VET402_GUARD_MODE: "block" },
    BLOCK,
    async () => {
      const res = await globalThis.fetch(SELLER);
      assert.equal(res.status, 200);
    },
    () => Response.json({ error: "invalid_query" }, { status: 400 }),
  );
});
