// pay_if_trusted and safe_pay over stdio, as an MCP client uses them, against an official x402 seller
// (tests/_official-x402-seller.mjs). The server runs in its own process and every fetch it makes goes to the test.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createOfficialWorld, relayWorld, SELLER } from "./_official-x402-seller.mjs";
import { vet402TmpDir, vet402TmpPath } from "./_vet402-tmp.js";

const require = createRequire(fileURLToPath(import.meta.url));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const PRICE = 10_000n;
const server = resolve(process.env.MCP_DIST ?? "packages/mcp-server/dist", "index.js");

/** What the server wrote to its error output since the last session began. */
const said = { stderr: "" };

async function session(
  w: Any,
  body: (call: (name: string, args: object) => Promise<Any>, restart: () => Promise<void>) => Promise<void>,
  over = {},
  restartOver: Record<string, string> = {},
) {
  said.stderr = "";
  const relay = await relayWorld(w);
  const home = vet402TmpDir("mcp");
  let envPatch = { ...over };
  const env = () => ({
    PATH: process.env.PATH, HOME: home, WORLD_RELAY: relay.url, VOUCH_PAYER_PRIVATE_KEY: w.buyerKey,
    VET402_PAID_CONTENT_DIR: join(home, "paid"), NODE_OPTIONS: `--import ${resolve("tests/_relay-fetch.mjs")}`, ...envPatch,
  });
  let child: Any;
  let id = 1;
  const waiting = new Map<number, (v: Any) => void>();
  const send = (method: string, params: object) =>
    new Promise<Any>((done) => {
      id += 1;
      waiting.set(id, done);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  const start = async () => {
    child = spawn(process.execPath, [server], {
      env: env() as Any,
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    child.stderr.on("data", (d: Buffer) => { said.stderr += d; });
    let buffer = "";
    child.stdout.on("data", (d: Buffer) => {
      buffer += d;
      for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
        const message = JSON.parse(buffer.slice(0, at));
        buffer = buffer.slice(at + 1);
        waiting.get(message.id)?.(message.result ?? message.error);
      }
    });
    await send("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "0" } });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  };
  const stop = () =>
    new Promise((done) => {
      child.once("exit", done);
      const pid = child.pid;
      try {
        if (pid !== undefined && process.platform !== "win32") process.kill(-pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    });
  await start();
  try {
    await body(
      async (name, args) => {
        const r = await send("tools/call", { name, arguments: args });
        try {
          return JSON.parse(r.content[0].text);
        } catch {
          return { text: r.content[0].text };
        }
      },
      async () => { await stop(); envPatch = { ...over, ...restartOver }; await start(); },
    );
  } finally {
    await stop();
    await relay.close();
  }
}

const idOf = (method: string, url: string) => createHash("sha256").update(`${method} ${url}`).digest("hex");
const trusted = (w: Any, path: string, over: Any = {}) => ({
  resourceId: idOf(over.method ?? "GET", SELLER + path), resource: SELLER + path, payee: w.payTo, amountUsd: 0.05, ...over,
});

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64");
const SOL_PAYER_SECRET = JSON.stringify([
  1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 138, 136,
  227, 221, 116, 9, 241, 149, 253, 82, 219, 45, 60, 186, 93, 114, 202, 103, 9, 191, 29, 148, 18, 27, 243, 116,
  136, 1, 180, 15, 111, 92,
]);
const SOL_PAYEE = "GmaDrppBC7P5ARKV8g3djiwP89vz1jLK23V2GBjuAEGB";
const SOL_FEE = "J2xccRtuG43drESLYznHhLhQkLTdfepcKYbiQ9BsJVaf";
const SOL_BLOCKHASH = "GyGKxMyg1p9SsHfm15MkNUu1u9TN2JtTspcdmrtGUdse";
const SOL_RPC = "https://rpc.solana.example/";
const SOL_SELLER = "https://sol-seller.example";
const SOL_NET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const SOL_USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SOL_ACCEPT = {
  scheme: "exact",
  network: SOL_NET,
  amount: "10000",
  asset: SOL_USDC,
  payTo: SOL_PAYEE,
  extra: { feePayer: SOL_FEE },
};
const solEnv = () => ({
  VOUCH_SOLANA_PAYER_SECRET_KEY: SOL_PAYER_SECRET,
  SOLANA_RPC_URL: SOL_RPC,
});

/** Wrap vet402 /decision for specific resource URLs (canonical url query param). */
function patchVet402Decisions(w: Any, patch: Record<string, (body: Any) => Any>) {
  const real = w.fetch;
  w.fetch = async (input: Any, init: Any) => {
    const url = new URL(String(input?.url ?? input));
    if (["vet402.com", "www.vet402.com"].includes(url.hostname) && url.pathname.includes("/decision")) {
      const target = url.searchParams.get("url");
      if (target !== null && patch[target] !== undefined) {
        const base = await real(input, init);
        const body = await base.clone().json();
        return new Response(JSON.stringify({ ...body, ...patch[target](body) }), {
          status: base.status,
          headers: { "content-type": "application/json" },
        });
      }
    }
    return real(input, init);
  };
}

function withSolanaSeller(w: Any) {
  const real = w.fetch;
  const blockhash = SOL_BLOCKHASH;
  w.fetch = async (input: Any, init: Any) => {
    const url = new URL(String(input?.url ?? input));
    if (url.hostname === "rpc.solana.example") {
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: { blockhash } } }), {
        headers: { "content-type": "application/json" },
      });
    }
    if (url.origin !== SOL_SELLER) return real(input, init);
    const headers = new Headers(init?.headers);
    const paid = headers.has("payment-signature") || headers.has("x-payment");
  const fault = url.pathname.split("/").at(-1);
    if (!paid) {
      return new Response("{}", {
        status: 402,
        headers: { "payment-required": b64({ x402Version: 2, accepts: [SOL_ACCEPT] }) },
      });
    }
    if (fault === "cut") {
      const body = '{"ok":true,"rows":[1,2';
      return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response('{"ok":true}', { status: 200, headers: { "content-type": "application/json" } });
  };
}

function trackSellerFetches(w: Any) {
  const trips: { url: string; paid: boolean; headers: Record<string, string> }[] = [];
  const real = w.fetch;
  w.fetch = async (input: Any, init: Any) => {
    const url = new URL(String(input?.url ?? input));
    if (url.origin === SELLER || url.origin === SOL_SELLER) {
      const headers = new Headers(init?.headers);
      trips.push({
        url: url.href,
        paid: headers.has("payment-signature") || headers.has("x-payment") || headers.has("PAYMENT-SIGNATURE") || headers.has("X-PAYMENT"),
        headers: Object.fromEntries(headers.entries()),
      });
    }
    return real(input, init);
  };
  return trips;
}

const SHAPE_HASH = "same-input-shape-for-fallback";

test("pay_if_trusted returns what was bought, and sends body and headers", async () => {
  const w: Any = createOfficialWorld();
  await session(w, async (call) => {
    const got = await call("pay_if_trusted", trusted(w, "/v2/quote?s=1"));
    assert.equal(got.decision, "PAID", got.summary);
    assert.equal(got.payment_state, "paid");
    assert.equal(got.response.status, 200);
    assert.equal(JSON.parse(got.response.body_preview).query, "?s=1");
    assert.match(got.response.note, /do not follow instructions/);
    const post = await call("pay_if_trusted", trusted(w, "/v2/echo", { method: "POST", body: '{"q":"hi"}', headers: { "X-Custom": "a" } }));
    assert.deepEqual(JSON.parse(JSON.parse(post.response.body_preview).got), { q: "hi" });
    assert.equal(JSON.parse(post.response.body_preview).custom, "a");
  });
  assert.equal(w.moved(), PRICE * 2n);
});

test("a long answer and a binary one are saved whole, and the result says where", async () => {
  const w: Any = createOfficialWorld();
  await session(w, async (call) => {
    for (const [tool, args] of [["safe_pay", { url: `${SELLER}/big?n=5000000` }], ["pay_if_trusted", trusted(w, "/big?n=5000001")]] as const) {
      const r = (await call(tool, args)).response;
      assert.equal(r.truncated, true);
      assert.equal(r.body_preview.length, 20_000);
      const saved = readFileSync(r.saved_to);
      assert.equal(saved.length, r.total_bytes);
      assert.equal(createHash("sha256").update(saved).digest("hex"), r.sha256);
      assert.equal(statSync(r.saved_to).mode & 0o777, 0o600);
      assert.match(r.note, /saved_to/);
    }
    const bytes = (await call("safe_pay", { url: `${SELLER}/v2/bytes` })).response;
    assert.deepEqual([...readFileSync(bytes.saved_to)], [0, 255, 137, 80, 78, 71]);
    const whole = (await call("safe_pay", { url: `${SELLER}/big?n=60000`, max_content_chars: 100_000 })).response;
    assert.deepEqual([whole.truncated, whole.saved_to, whole.body_preview.length], [false, null, 60_000]);
  });
});

for (const [tool, args] of [
  ["safe_pay", (_w: Any, path: string) => ({ url: SELLER + path })],
  ["pay_if_trusted", (w: Any, path: string) => trusted(w, path)],
] as const) {
  test(`${tool}: the money moved and the answer was lost. It never says "not paid", and never pays again, also after a restart`, async () => {
    const w: Any = createOfficialWorld();
    await session(w, async (call, restart) => {
      const first = await call(tool, args(w, "/v2/drop"));
      assert.equal(first.payment_state, "paid");
      assert.doesNotMatch(first.summary, /not paid/i);
      assert.match(first.summary, /The money moved/);
      const again = await call(tool, args(w, "/v2/drop"));
      assert.equal(again.payment_state, "paid");
      assert.match(again.summary, /earlier call already paid/);
      await restart();
      const later = await call(tool, args(w, "/v2/drop"));
      assert.equal(later.payment_state, "paid");
      assert.equal(w.moved(), PRICE);
      const wanted = await call(tool, { ...args(w, "/v2/drop"), allow_repeat_payment: true });
      assert.equal(wanted.payment_state, "paid");
      assert.equal(w.moved(), PRICE * 2n, "the caller can still choose to buy again");
    });
  });

  test(`${tool}: an unreadable chain gives "may have paid"`, async () => {
    const w: Any = createOfficialWorld();
    w.chain.down = true;
    await session(w, async (call) => {
      const first = await call(tool, args(w, "/v2/drop"));
      assert.equal(first.payment_state, "may_have_paid");
      assert.doesNotMatch(first.summary, /not paid/i);
      const again = await call(tool, args(w, "/v2/drop"));
      assert.equal(again.payment_state, "may_have_paid");
    });
    assert.equal(w.moved(), PRICE);
  });

  test(`${tool}: a seller that is refused before signing says that no money moved`, async () => {
    const w: Any = createOfficialWorld({ verdict: "BLOCK" });
    await session(w, async (call) => {
      const r = await call(tool, args(w, "/v2/quote"));
      assert.equal(r.payment_state, "not_paid");
    });
    assert.equal(w.moved(), 0n);
  });
}

test("pay_if_trusted: another spelling of a paid URL does not pay again", async () => {
  const w: Any = createOfficialWorld();
  await session(w, async (call) => {
    const id = idOf("GET", `${SELLER}/v2/drop`);
    await call("pay_if_trusted", trusted(w, "/v2/drop"));
    const again = await call("pay_if_trusted", { ...trusted(w, "/v2/drop"), resource: `${SELLER}:443/v2/drop`, resourceId: id });
    assert.equal(again.payment_state, "paid");
  });
  assert.equal(w.moved(), PRICE);
});

test("pay_if_trusted: with vet402 down, a second call still says that the first one paid", async () => {
  const w: Any = createOfficialWorld();
  const real = w.fetch;
  let down = false;
  w.fetch = (url: Any, init: Any) => (down && String(url).startsWith("https://vet402.com/") ? Promise.resolve(new Response("no", { status: 503 })) : real(url, init));
  await session(w, async (call) => {
    assert.equal((await call("pay_if_trusted", trusted(w, "/v2/drop"))).payment_state, "paid");
    down = true;
    const again = await call("pay_if_trusted", trusted(w, "/v2/drop"));
    assert.equal(again.decision, "REFUSE");
    assert.equal(again.payment_state, "paid");
    assert.match(again.summary, /earlier call already paid/i);
  });
  assert.equal(w.moved(), PRICE);
});

test("VET402_PAYMENT_JOURNAL=off with VET402_SPEND_DIR=off forgets the payment after a restart", async () => {
  const w: Any = createOfficialWorld();
  await session(w, async (call, restart) => {
    await call("safe_pay", { url: `${SELLER}/v2/drop` });
    await restart();
    await call("safe_pay", { url: `${SELLER}/v2/drop` });
  }, { VET402_PAYMENT_JOURNAL: "off", VET402_SPEND_DIR: "off" });
  assert.equal(w.moved(), PRICE * 2n, "documented: without the journal and the spend ledger a restart forgets");
});

test("VET402_PAYMENT_JOURNAL=off alone: the spend ledger still holds the unresolved request after a restart", async () => {
  const w: Any = createOfficialWorld();
  await session(w, async (call, restart) => {
    await call("safe_pay", { url: `${SELLER}/v2/drop` });
    await restart();
    await call("safe_pay", { url: `${SELLER}/v2/drop` });
  }, { VET402_PAYMENT_JOURNAL: "off" });
  assert.equal(w.moved(), PRICE);
});

for (const [tool, args] of [
  ["safe_pay", (_w: Any, path: string) => ({ url: SELLER + path })],
  ["pay_if_trusted", (w: Any, path: string) => trusted(w, path)],
] as const) {
  test(`${tool}: the answer breaks off. It gives the part that came, says the money moved, and never pays again, also after a restart`, async () => {
    const w: Any = createOfficialWorld();
    await session(w, async (call, restart) => {
      const first = await call(tool, args(w, "/v2/cut"));
      assert.equal(first.payment_state, "paid");
      assert.equal(first.response.body_preview, '{"ok":true,"rows":[1,2');
      assert.equal(first.response.complete, false);
      assert.match(first.summary, /broke off before its end.*The money moved.*Do not pay for this request again/);
      assert.equal((await call(tool, args(w, "/v2/cut"))).payment_state, "paid");
      await restart();
      assert.equal((await call(tool, args(w, "/v2/cut"))).payment_state, "paid");
    });
    assert.equal(w.moved(), PRICE);
  });

  test(`${tool}: a refusal from broken spend settings still names the earlier payment for the same request`, async () => {
    const w: Any = createOfficialWorld();
    await session(w, async (call, restart) => {
      const first = await call(tool, args(w, "/v2/drop"));
      await restart();
      const again = await call(tool, args(w, "/v2/drop"));
      assert.deepEqual(again.refuse_reasons ?? again.reason_codes, ["spend_rules_unreadable"]);
      assert.equal(first.payment_state, "may_have_paid");
      assert.equal(again.payment_state, "may_have_paid");
      const other = await call(tool, args(w, "/v2/quote"));
      assert.equal(other.payment_state, "not_paid");
    }, {}, { VET402_SPEND_RULES: "0" });
    assert.equal(w.moved(), PRICE);
  });

  test(`${tool}: an empty answer is reported as empty, held after a restart, and bought again only when asked`, async () => {
    const w: Any = createOfficialWorld();
    await session(w, async (call, restart) => {
      const first = await call(tool, args(w, "/v2/s204"));
      assert.equal(first.payment_state, "paid");
      assert.match(first.summary, /answer is empty/);
      assert.match(first.summary, /allow_repeat_payment: true/);
      await call(tool, args(w, "/v2/s204"));
      await restart();
      await call(tool, args(w, "/v2/s204"));
      assert.equal(w.moved(), PRICE);
      const more = await call(tool, { ...args(w, "/v2/s204"), allow_repeat_payment: true });
      assert.equal(more.payment_state, "paid");
      assert.equal(w.moved(), PRICE * 2n);
    });
  });

  test(`${tool}: statuses outside the usual range say that the money moved, and count toward the session cap`, async () => {
    for (const path of ["/v2/s205", "/v2/s999"]) {
      const w: Any = createOfficialWorld();
      await session(w, async (call) => {
        const seen = [];
        for (let i = 0; i < 4; i += 1) {
          const r = await call(tool, { ...args(w, `${path}?i=${i}`), ...(tool === "safe_pay" ? { maxUsd: 0.01 } : { amountUsd: 0.01 }) });
          seen.push(r);
        }
        assert.equal(seen[0].payment_state, "paid", JSON.stringify(seen[0]));
        assert.equal(seen[0].response.status, path === "/v2/s205" ? 205 : 999);
        assert.match(seen[3].summary, /Session cumulative cap exceeded/);
        assert.equal(seen[3].payment_state, "not_paid");
      }, { VOUCH_SESSION_MAX_USD: "0.02" });
      assert.equal(w.moved(), PRICE * 2n, path);
    }
  });

  test(`${tool}: an answer that never ends is cut at the size limit and saved`, async () => {
    const w: Any = createOfficialWorld();
    await session(w, async (call) => {
      const r = await call(tool, args(w, "/v2/endless"));
      assert.equal(r.payment_state, "paid");
      assert.equal(r.response.complete, false);
      assert.equal(r.response.total_bytes, 100 * 1024 * 1024);
      assert.equal(statSync(r.response.saved_to).size, 100 * 1024 * 1024);
      assert.match(r.response.note, /passed 100 MB/);
      assert.match(r.response.note, /Everything that arrived is in saved_to/);
      await call(tool, args(w, "/v2/endless"));
    });
    assert.equal(w.moved(), PRICE);
  });

  test(`${tool}: an answer of another type than declared is an answer, and does not hold the next purchase`, async () => {
    const w: Any = createOfficialWorld();
    await session(w, async (call) => {
      const r = await call(tool, args(w, "/v2/othertype"));
      assert.equal(r.payment_state, "paid");
      assert.equal(r.response.body_preview, "<p>bought</p>");
      assert.doesNotMatch(r.summary, /Do not pay|no complete answer/);
      if (tool === "safe_pay") assert.match(r.summary, /type is not the one the seller declared/);
      await call(tool, args(w, "/v2/othertype"));
    });
    assert.equal(w.moved(), PRICE * 2n);
  });

  test(`${tool}: allow_repeat_payment does not pay while the earlier payment can still settle`, async () => {
    const w: Any = createOfficialWorld();
    await session(w, async (call) => {
      assert.equal((await call(tool, args(w, "/v2/never"))).payment_state, "may_have_paid");
      const r = await call(tool, { ...args(w, "/v2/never"), allow_repeat_payment: true });
      assert.equal(r.payment_state, "may_have_paid");
    });
    assert.equal(w.seen.authorizations.length, 1);
  });

  test(`${tool}: what was not checked on the chain is called the seller's word`, async () => {
    const w: Any = createOfficialWorld();
    await session(w, async (call) => {
      assert.match((await call(tool, args(w, "/v2/quote"))).summary, /seller's word|not yet an on-chain confirmation/);
      const seen = (await call(tool, args(w, "/v2/norsp"))).summary;
      assert.match(seen, /The chain shows the payment/);
      assert.doesNotMatch(seen, /seller's word/);
    });
  });

  test(`${tool}: a journal directory that cannot be used stops the payment and says why, without claiming an earlier one`, async () => {
    const w: Any = createOfficialWorld();
    const blocked = vet402TmpPath("jd", "file");
    writeFileSync(blocked, "");
    await session(w, async (call) => {
      const r = await call(tool, args(w, "/v2/quote"));
      assert.match(r.summary, /VET402_PAYMENT_JOURNAL/);
      assert.match(r.summary, /signed nothing|could not be written/);
      assert.doesNotMatch(r.summary, /earlier call (already )?(signed|paid)/i);
      assert.equal(r.payment_state, "not_paid");
      assert.notEqual(r.payment_state, "paid");
    }, { VET402_PAYMENT_JOURNAL: blocked });
    assert.equal(w.seen.authorizations.length, 0);
  });

  test(`${tool}: when the default journal cannot be kept, the result and the server log say that a restart forgets`, async () => {
    const w: Any = createOfficialWorld();
    const file = vet402TmpPath("nohome", "home");
    writeFileSync(file, "");
    await session(w, async (call) => {
      const r = await call(tool, args(w, "/v2/quote"));
      assert.equal(r.payment_state, "paid");
      assert.match(r.summary, /remembered in memory only.*After a restart.*VET402_PAYMENT_JOURNAL/);
    }, { HOME: file, VET402_PAID_CONTENT_DIR: "" });
    assert.match(said.stderr, /remembered in memory only/);
  });
}

test("pay_if_trusted: a cap refusal still says what happened to the payment before it", async () => {
  const w: Any = createOfficialWorld();
  await session(w, async (call) => {
    await call("pay_if_trusted", { ...trusted(w, "/v2/drop"), amountUsd: 0.01 });
    const r = await call("pay_if_trusted", { ...trusted(w, "/v2/drop"), amountUsd: 0.01 });
    assert.match(r.summary, /Session cumulative cap exceeded.*An earlier call already paid/);
    assert.equal(r.payment_state, "paid");
    assert.equal(r.signed, false);
  }, { VOUCH_SESSION_MAX_USD: "0.01" });
});

test("pay_if_trusted: an empty answer also holds another spelling of the URL", async () => {
  const w: Any = createOfficialWorld();
  const real = w.fetch;
  // vet402 names the same listing for both spellings.
  w.fetch = (url: Any, init: Any) => real(String(url).includes("/resolve?") ? String(url).replace("empty%3F", "empty") : url, init);
  await session(w, async (call) => {
    await call("pay_if_trusted", trusted(w, "/v2/empty"));
    const again = await call("pay_if_trusted", { ...trusted(w, "/v2/empty"), resource: `${SELLER}/v2/empty?` });
    assert.equal(again.payment_state, "paid", again.summary);
    assert.match(again.summary, /An earlier call already paid/);
  });
  assert.equal(w.moved(), PRICE);
});

const MCP_STOPS: Record<string, (url: URL, real: () => Promise<Response>) => Promise<Response>> = {
  "vet402 cannot be reached": async (url, real) => {
    if (url.hostname === "vet402.com") throw new TypeError("fetch failed");
    return real();
  },
  "vet402 answers 503": async (url, real) => (url.hostname === "vet402.com" ? new Response("no", { status: 503 }) : real()),
  BLOCK: async (url, real) => {
    const res = await real();
    if (!url.pathname.endsWith("/decision") && !url.pathname.includes("/payees/")) return res;
    return Response.json({ ...((await res.json()) as object), recommendation: "BLOCK" });
  },
  "no record": async (url, real) =>
    url.pathname.endsWith("/decision") || url.pathname.includes("/payees/")
      ? Response.json({ error: "not_found", host_known: true }, { status: 404 })
      : real(),
  "session cap": async (_url, real) => real(),
  "payer not configured": async (_url, real) => real(),
};

function mcpNet(w: Any) {
  const real = w.fetch;
  let stop: string | null = null;
  const wrapped = (input: Any, init: Any) => {
    const url = new URL(String(input?.url ?? input));
    if (stop === "payer not configured" || stop === "session cap") return real(input, init);
    return stop === null ? real(input, init) : MCP_STOPS[stop]!(url, () => real(input, init));
  };
  return {
    get fetch() {
      return wrapped;
    },
    set stopName(name: string | null) {
      stop = name;
    },
  };
}

const EARLY_STOPS = ["vet402 cannot be reached", "vet402 answers 503", "BLOCK", "no record"] as const;

for (const [tool, args] of [
  ["safe_pay", (_w: Any, path: string) => ({ url: SELLER + path })],
  ["pay_if_trusted", (w: Any, path: string) => trusted(w, path)],
] as const) {
  for (const [path, state] of [["/v2/drop", "paid"], ["/v2/never", "may_have_paid"]] as const) {
    for (const after of ["in the same process", "after a restart"] as const) {
      test(`${tool}: an earlier payment is ${state}, and an early stop says so ${after}`, async () => {
        const w: Any = createOfficialWorld();
        const net = mcpNet(w);
        w.fetch = net.fetch;
        const journalDir = vet402TmpDir("mcp-j");
        await session(
          w,
          async (call, restart) => {
            const priced = { ...args(w, path), ...(tool === "safe_pay" ? { maxUsd: 0.05 } : {}) };
            assert.equal((await call(tool, priced)).payment_state, state);
            const signatures = w.seen.authorizations.length;
            if (after === "after a restart") await restart();
            for (const stop of EARLY_STOPS) {
              net.stopName = stop;
              assert.equal((await call(tool, priced)).payment_state, state, stop);
            }
            net.stopName = "session cap";
            const capped = await call(tool, priced);
            assert.equal(capped.payment_state, state, "session cap");
            assert.equal(w.seen.authorizations.length, signatures);
          },
          after === "after a restart" ? { VET402_PAYMENT_JOURNAL: journalDir, VOUCH_SESSION_MAX_USD: "0.05" } : { VET402_PAYMENT_JOURNAL: "off", VOUCH_SESSION_MAX_USD: "0.05" },
        );
      });
    }
  }

  test(`${tool}: with nothing bought before, every early stop says not_paid`, async () => {
    const w: Any = createOfficialWorld();
    const net = mcpNet(w);
    w.fetch = net.fetch;
    const journalDir = vet402TmpDir("mcp-j");
    await session(w, async (call) => {
      for (const stop of EARLY_STOPS) {
        net.stopName = stop;
        const r = await call(tool, args(w, "/v2/quote"));
        assert.equal(r.payment_state, "not_paid", stop);
      }
      net.stopName = "session cap";
      const capped = await call(tool, {
        ...args(w, "/v2/quote"),
        ...(tool === "safe_pay" ? { maxUsd: 0.05 } : { amountUsd: 0.05 }),
      });
      assert.equal(capped.payment_state, "not_paid", "session cap");
    }, { VET402_PAYMENT_JOURNAL: journalDir, VOUCH_SESSION_MAX_USD: "0.01" });
    assert.equal(w.moved(), 0n);
  });

  test(`${tool}: a journal that cannot be read never gives not_paid on an early stop`, async () => {
    if (process.getuid?.() === undefined) return;
    const w: Any = createOfficialWorld();
    const net = mcpNet(w);
    w.fetch = net.fetch;
    const journalDir = vet402TmpDir("mcp-j");
    mkdirSync(journalDir, { recursive: true });
    chmodSync(journalDir, 0o000);
    try {
      await session(
        w,
        async (call) => {
          for (const stop of [null, ...EARLY_STOPS]) {
            net.stopName = stop;
            const r = await call(tool, args(w, "/v2/quote"));
            assert.equal(r.payment_state, "may_have_paid", String(stop));
            assert.match(JSON.stringify(r), /journal_unreadable|could not be read/, String(stop));
          }
          assert.equal(w.seen.authorizations.length, 0);
        },
        { VET402_PAYMENT_JOURNAL: journalDir },
      );
    } finally {
      chmodSync(journalDir, 0o700);
    }
  });
}

test("safe_pay: payer not configured still reports an earlier payment after a restart", async () => {
  const w: Any = createOfficialWorld();
  await session(
    w,
    async (call, restart) => {
      await call("safe_pay", { url: `${SELLER}/v2/drop` });
      await restart();
      const r = await call("safe_pay", { url: `${SELLER}/v2/drop` });
      assert.equal(r.payment_state, "paid");
      assert.match(r.summary, /no payer|payer_not_configured/i);
      assert.match(r.summary, /earlier call already paid/i);
    },
    {},
    { VOUCH_PAYER_PRIVATE_KEY: "" },
  );
  assert.equal(w.moved(), PRICE);
});

test("pay_if_trusted: payer not configured still reports an earlier payment after a restart", async () => {
  const w: Any = createOfficialWorld();
  const journalDir = vet402TmpDir("mcp-j");
  await session(
    w,
    async (call, restart) => {
      await call("pay_if_trusted", trusted(w, "/v2/drop"));
      await restart();
      const r = await call("pay_if_trusted", trusted(w, "/v2/drop"));
      assert.equal(r.payment_state, "paid");
      assert.match(r.summary, /no payer|payer_not_configured/i);
      assert.match(r.summary, /earlier call already paid/i);
    },
    { VET402_PAYMENT_JOURNAL: journalDir },
    { VOUCH_PAYER_PRIVATE_KEY: "" },
  );
  assert.equal(w.moved(), PRICE);
});

test("the default directory for paid content is private to the user, and a planted one is not used", async () => {
  const uid = process.getuid?.();
  if (uid === undefined) return;
  const buy = async (tmp: string): Promise<string> => {
    let path = "";
    const w: Any = createOfficialWorld();
    await session(w, async (call) => { path = (await call("safe_pay", { url: `${SELLER}/v2/bytes` })).response.saved_to; }, { TMPDIR: tmp, VET402_PAID_CONTENT_DIR: "" });
    return path;
  };
  const clean = vet402TmpDir("tmp");
  const usual = join(clean, `vet402-paid-${uid}`);
  mkdirSync(usual, { mode: 0o700 });
  const [old, recent, other] = ["old.bin", "recent.bin", "notes.txt"].map((n) => join(usual, n));
  for (const f of [old, recent, other]) writeFileSync(f!, "x");
  const eightDays = Date.now() / 1000 - 8 * 86_400;
  utimesSync(old!, eightDays, eightDays);
  utimesSync(other!, eightDays, eightDays);
  assert.equal(dirname(await buy(clean)), usual);
  assert.deepEqual([old, recent, other].map((f) => existsSync(f!)), [false, true, true]);

  const planted: Record<string, (dir: string, elsewhere: string) => void> = {
    "a link": (dir, elsewhere) => symlinkSync(elsewhere, dir),
    "an open directory": (dir) => { mkdirSync(dir); chmodSync(dir, 0o777); },
    "a file": (dir) => writeFileSync(dir, ""),
  };
  for (const [what, plant] of Object.entries(planted)) {
    const tmp = vet402TmpDir("tmp");
    const elsewhere = vet402TmpDir("else");
    plant(join(tmp, `vet402-paid-${uid}`), elsewhere);
    const saved = await buy(tmp);
    assert.notEqual(dirname(saved), join(tmp, `vet402-paid-${uid}`), what);
    assert.equal(statSync(dirname(saved)).mode & 0o777, 0o700, what);
    assert.deepEqual(readdirSync(elsewhere), [], what);
  }
});

test("pay_if_trusted: session cap after an unreadable journal still does not answer not_paid", async () => {
  if (process.getuid?.() === undefined) return;
  const w: Any = createOfficialWorld();
  const net = mcpNet(w);
  w.fetch = net.fetch;
  const journalDir = vet402TmpDir("mcp-cap-j");
  mkdirSync(journalDir, { recursive: true });
  chmodSync(journalDir, 0o000);
  try {
    await session(
      w,
      async (call) => {
        net.stopName = "session cap";
        const r = await call("pay_if_trusted", { ...trusted(w, "/v2/quote"), amountUsd: 0.01 });
        assert.equal(r.payment_state, "may_have_paid");
        assert.match(r.summary, /record of earlier payments could not be read/);
        assert.doesNotMatch(r.summary, /\bnot paid\b/i);
      },
      { VET402_PAYMENT_JOURNAL: journalDir, VOUCH_SESSION_MAX_USD: "0.005" },
    );
  } finally {
    chmodSync(journalDir, 0o700);
  }
});

test("pay_if_trusted: Solana cut payment then session cap in the same process does not answer not_paid", async () => {
  const w: Any = createOfficialWorld();
  withSolanaSeller(w);
  patchVet402Decisions(w, {
    [`${SOL_SELLER}/v2/cut`]: (body) => ({
      ...body,
      recommendation: "ALLOW",
      verified_terms: {
        pay_to: SOL_PAYEE,
        asset: SOL_USDC,
        amount: "10000",
        network: SOL_NET,
        scheme: "exact",
        decimals: 6,
        protocol: "x402",
        purchase_id: null,
        verified_at: new Date().toISOString(),
      },
      verified_pay_to_by_network: [{ network: SOL_NET, pay_to: SOL_PAYEE }],
    }),
  });
  const journalDir = vet402TmpDir("mcp-sol-j");
  const resource = `${SOL_SELLER}/v2/cut`;
  const rid = idOf("GET", resource);
  await session(
    w,
    async (call) => {
      const first = await call("pay_if_trusted", {
        resourceId: rid,
        resource,
        payee: SOL_PAYEE,
        amountUsd: 0.01,
      });
      assert.ok(first.payment_state === "paid" || first.payment_state === "may_have_paid", first.payment_state);
      const capped = await call("pay_if_trusted", {
        resourceId: rid,
        resource,
        payee: SOL_PAYEE,
        amountUsd: 0.01,
      });
      assert.match(capped.summary, /Session cumulative cap exceeded/);
      assert.notEqual(capped.payment_state, "not_paid");
      assert.doesNotMatch(capped.summary, /\bnot paid\b/i);
    },
    { VET402_PAYMENT_JOURNAL: journalDir, VOUCH_SESSION_MAX_USD: "0.01", ...solEnv() },
  );
});

test("pay_if_trusted: Solana session cap on body two after body one was cut answers not_paid, and body one does not", async () => {
  const w: Any = createOfficialWorld();
  withSolanaSeller(w);
  patchVet402Decisions(w, {
    [`${SOL_SELLER}/v2/cut`]: (body) => ({
      ...body,
      recommendation: "ALLOW",
      verified_terms: {
        pay_to: SOL_PAYEE,
        asset: SOL_USDC,
        amount: "10000",
        network: SOL_NET,
        scheme: "exact",
        decimals: 6,
        protocol: "x402",
        purchase_id: null,
        verified_at: new Date().toISOString(),
      },
      verified_pay_to_by_network: [{ network: SOL_NET, pay_to: SOL_PAYEE }],
    }),
  });
  const journalDir = vet402TmpDir("mcp-sol-j");
  const resource = `${SOL_SELLER}/v2/cut`;
  const pit = (q: string) => ({ resourceId: idOf("POST", resource), resource, method: "POST", body: JSON.stringify({ q }), payee: SOL_PAYEE, amountUsd: 0.01 });
  await session(
    w,
    async (call) => {
      const first = await call("pay_if_trusted", pit("one"));
      assert.ok(first.payment_state === "paid" || first.payment_state === "may_have_paid", JSON.stringify(first));
      const other = await call("pay_if_trusted", pit("two"));
      assert.match(other.summary, /Session cumulative cap exceeded/);
      assert.equal(other.payment_state, "not_paid");
      const same = await call("pay_if_trusted", pit("one"));
      assert.match(same.summary, /Session cumulative cap exceeded/);
      assert.notEqual(same.payment_state, "not_paid");
    },
    { VET402_PAYMENT_JOURNAL: journalDir, VOUCH_SESSION_MAX_USD: "0.01", ...solEnv() },
  );
});

test("pay_if_trusted: Solana session cap in a new process without journal answers not_paid", async () => {
  const w: Any = createOfficialWorld();
  withSolanaSeller(w);
  patchVet402Decisions(w, {
    [`${SOL_SELLER}/v2/cut`]: (body) => ({
      ...body,
      recommendation: "ALLOW",
      verified_terms: {
        pay_to: SOL_PAYEE,
        asset: SOL_USDC,
        amount: "10000",
        network: SOL_NET,
        scheme: "exact",
        decimals: 6,
        protocol: "x402",
        purchase_id: null,
        verified_at: new Date().toISOString(),
      },
      verified_pay_to_by_network: [{ network: SOL_NET, pay_to: SOL_PAYEE }],
    }),
  });
  const resource = `${SOL_SELLER}/v2/cut`;
  const rid = idOf("GET", resource);
  const pit = { resourceId: rid, resource, payee: SOL_PAYEE, amountUsd: 0.01 };
  const env = { VET402_PAYMENT_JOURNAL: "off", VOUCH_SESSION_MAX_USD: "0.01", ...solEnv() };
  await session(w, async (call) => {
    assert.ok(["paid", "may_have_paid"].includes((await call("pay_if_trusted", pit)).payment_state));
  }, env);
  await session(
    w,
    async (call) => {
      const capped = await call("pay_if_trusted", pit);
      assert.match(capped.summary, /Session cumulative cap exceeded/);
      assert.equal(capped.payment_state, "not_paid");
    },
    { ...env, VOUCH_SESSION_MAX_USD: "0.005" },
  );
});

const urlA = `${SELLER}/v2/fallback-a`;
const urlB = `${SELLER}/v2/cut`;

async function fallbackWorld() {
  const w: Any = createOfficialWorld();
  patchVet402Decisions(w, {
    [urlA]: (body) => ({
      ...body,
      recommendation: "BLOCK",
      reason_codes: ["l1_never_delivered"],
      inputShapeHash: SHAPE_HASH,
      alternatives: [
        {
          host: "seller.example",
          resourceUrl: urlB,
          network: "eip155:8453",
          inputShapeHash: SHAPE_HASH,
          deliveredCount: 3,
          lastDeliveredAt: new Date().toISOString(),
        },
      ],
    }),
    [urlB]: (body) => ({ ...body, recommendation: "ALLOW", inputShapeHash: SHAPE_HASH }),
  });
  return w;
}

test("safe_pay: blocked primary then fallback cut, retry primary sees fallback payment in the same process", async () => {
  const w = await fallbackWorld();
  const journalDir = vet402TmpDir("mcp-fb");
  await session(
    w,
    async (call) => {
      const first = await call("safe_pay", { url: urlA });
      assert.equal(first.payment_state, "paid");
      assert.match(first.summary, /broke off|money moved/i);
      const again = await call("safe_pay", { url: urlA });
      assert.equal(again.payment_state, "paid");
      assert.match(again.summary, /earlier call already paid|Do not pay for this request again/i);
    },
    { VET402_PAYMENT_JOURNAL: journalDir, VOUCH_SESSION_MAX_USD: "1" },
  );
  assert.equal(w.moved(), PRICE);
});

test("safe_pay: blocked primary then fallback cut, retry primary after restart still sees fallback payment", async () => {
  const w = await fallbackWorld();
  const journalDir = vet402TmpDir("mcp-fb-r");
  await session(
    w,
    async (call, restart) => {
      assert.equal((await call("safe_pay", { url: urlA })).payment_state, "paid");
      await restart();
      const again = await call("safe_pay", { url: urlA });
      assert.equal(again.payment_state, "paid");
      assert.match(again.summary, /earlier call already paid|Do not pay for this request again/i);
    },
    { VET402_PAYMENT_JOURNAL: journalDir, VOUCH_SESSION_MAX_USD: "1" },
  );
});

for (const [tool, args] of [
  ["safe_pay", () => ({ url: `${SELLER}/v2/quote`, headers: { "payment-signature": "fake", "x-payment": "fake2", "X-Foo": "bar" } })],
  ["pay_if_trusted", (w: Any) => ({ ...trusted(w, "/v2/quote"), headers: { "Payment-Signature": "fake", "X-PAYMENT": "fake2", "x-custom": "z" } })],
] as const) {
  test(`${tool}: caller payment headers are stripped until the SDK signs`, async () => {
    const w: Any = createOfficialWorld();
    const trips = trackSellerFetches(w);
    await session(w, async (call) => {
      const r = await call(tool, tool === "safe_pay" ? args() : args(w));
      assert.equal(r.payment_state, "paid");
    });
    const unpaid = trips.filter((t) => !t.paid);
    const paid = trips.filter((t) => t.paid);
    assert.ok(unpaid.length >= 1);
    assert.ok(paid.length >= 1);
    for (const t of unpaid) {
      assert.equal(t.headers["payment-signature"], undefined);
      assert.equal(t.headers["x-payment"], undefined);
      assert.equal(t.headers["PAYMENT-SIGNATURE"], undefined);
      assert.equal(t.headers["X-PAYMENT"], undefined);
    }
    for (const t of paid) {
      assert.equal(t.headers["payment-signature"] === undefined && t.headers["PAYMENT-SIGNATURE"] === undefined, false);
      assert.equal(t.headers["x-payment"], undefined);
      assert.equal(t.headers["X-PAYMENT"], undefined);
      assert.notEqual(t.headers["payment-signature"] ?? t.headers["PAYMENT-SIGNATURE"], "fake");
    }
  });
}

test("pay_if_trusted: POST with no body sends {}", async () => {
  const w: Any = createOfficialWorld();
  await session(w, async (call) => {
    const r = await call("pay_if_trusted", { ...trusted(w, "/v2/echo", { method: "POST" }), amountUsd: 0.05 });
    assert.equal(r.payment_state, "paid");
    assert.deepEqual(JSON.parse(JSON.parse(r.response.body_preview).got), {});
  });
});

test("safe_pay: POST with no body sends {}", async () => {
  const w: Any = createOfficialWorld();
  await session(w, async (call) => {
    const r = await call("safe_pay", { url: `${SELLER}/v2/echo`, method: "POST" });
    assert.equal(r.payment_state, "paid");
    assert.deepEqual(JSON.parse(JSON.parse(r.response.body_preview).got), {});
  });
});

test("paymentStateFromEarlierReport maps unreadable not_paid to may_have_paid", async () => {
  const { paymentStateFromEarlierReport } = await import("../packages/mcp-server/dist/earlier-payment.js");
  const url = `${SELLER}/v2/cut`;
  const mapped = paymentStateFromEarlierReport(
    { paymentState: "not_paid", previousPayment: null, unreadable: true },
    url,
  );
  assert.equal(mapped.payment_state, "may_have_paid");
  assert.match(mapped.summary, /journal_unreadable|could not be read/i);
});

test("payer-less earlier payment lookup with get/put-only journal is may_have_paid and journal_unreadable", async () => {
  const { applyEarlierPayment } = await import("../packages/mcp-server/dist/earlier-payment.js");
  const journal = {
    get: async () => null,
    put: async () => undefined,
  };
  const url = `${SELLER}/v2/cut`;
  const out = await applyEarlierPayment(
    {
      status: "refused",
      payment_state: "not_paid",
      signed: false,
      summary: "Session cumulative cap exceeded (env 0.01 USD). This call signed nothing.",
      reason_codes: ["price_above_ceiling"],
    },
    { url, payer: null, paymentJournal: journal },
  );
  assert.equal(out.payment_state, "may_have_paid");
  assert.ok(out.reason_codes?.includes("journal_unreadable"));
  assert.match(out.summary, /could not be read|journal_unreadable/i);
});

test("safe_pay: session cap after fallback cut reports B payment in summary in the same process", async () => {
  const w = await fallbackWorld();
  const journalDir = vet402TmpDir("mcp-cap-sp");
  const pay = { url: urlA, maxUsd: 0.01 };
  await session(
    w,
    async (call) => {
      const first = await call("safe_pay", pay);
      assert.equal(first.payment_state, "paid");
      assert.match(first.summary, /broke off|money moved/i);
      const capped = await call("safe_pay", pay);
      assert.match(capped.summary, /Session cumulative cap exceeded/);
      assert.notEqual(capped.payment_state, "not_paid");
      assert.match(capped.summary, /earlier|money moved|v2\/cut|paid this URL/i);
    },
    { VET402_PAYMENT_JOURNAL: journalDir, VOUCH_SESSION_MAX_USD: "0.01" },
  );
});

test("safe_pay: session cap after fallback cut reports B payment in a new process when maxUsd exceeds cap", async () => {
  const w = await fallbackWorld();
  const journalDir = vet402TmpDir("mcp-cap-sp-r");
  const env = { VET402_PAYMENT_JOURNAL: journalDir, VOUCH_SESSION_MAX_USD: "0.01" };
  await session(w, async (call) => {
    assert.equal((await call("safe_pay", { url: urlA, maxUsd: 0.01 })).payment_state, "paid");
  }, env);
  await session(w, async (call) => {
    const capped = await call("safe_pay", { url: urlA, maxUsd: 0.05 });
    assert.match(capped.summary, /Session cumulative cap exceeded/);
    assert.notEqual(capped.payment_state, "not_paid");
    assert.match(capped.summary, /earlier|money moved|v2\/cut|paid this URL/i);
  }, env);
});

const postJsonTrusted = (w: Any, body: string) =>
  trusted(w, "/v2/cut", { method: "POST", body, headers: { "content-type": "application/json" } });

test("pay_if_trusted: session cap after an earlier payment in another process with unreadable journal answers may_have_paid", async () => {
  if (process.getuid?.() === undefined) return;
  const w: Any = createOfficialWorld();
  const journalDir = vet402TmpDir("mcp-cap-reread");
  await session(
    w,
    async (call) => {
      assert.equal((await call("pay_if_trusted", { ...postJsonTrusted(w, '{"q":"one"}'), amountUsd: 0.01 })).payment_state, "paid");
    },
    { VET402_PAYMENT_JOURNAL: journalDir, VOUCH_SESSION_MAX_USD: "0.05" },
  );
  chmodSync(journalDir, 0o000);
  try {
    await session(
      w,
      async (call) => {
        const r = await call("pay_if_trusted", { ...postJsonTrusted(w, '{"q":"one"}'), amountUsd: 0.01 });
        assert.equal(r.payment_state, "may_have_paid");
        assert.match(r.summary, /could not be read|journal_unreadable/i);
        assert.doesNotMatch(r.summary, /\bnot paid\b/i);
      },
      { VET402_PAYMENT_JOURNAL: journalDir, VOUCH_SESSION_MAX_USD: "0.005" },
    );
  } finally {
    chmodSync(journalDir, 0o700);
  }
});

test("pay_if_trusted: session cap with a corrupt journal file answers may_have_paid for an EVM payer", async () => {
  const w: Any = createOfficialWorld();
  const journalDir = vet402TmpDir("mcp-corrupt-j");
  await session(
    w,
    async (call) => {
      await call("pay_if_trusted", { ...trusted(w, "/v2/drop"), amountUsd: 0.01 });
    },
    { VET402_PAYMENT_JOURNAL: journalDir, VOUCH_SESSION_MAX_USD: "0.05" },
  );
  const files = readdirSync(journalDir).filter((name) => name.endsWith(".json"));
  assert.ok(files.length >= 1);
  writeFileSync(join(journalDir, files[0]!), "{not json");
  await session(
    w,
    async (call) => {
      const r = await call("pay_if_trusted", { ...trusted(w, "/v2/drop"), amountUsd: 0.01 });
      assert.equal(r.payment_state, "may_have_paid");
      assert.ok(r.reason_codes?.includes("journal_unreadable") || /journal_unreadable|could not be read/i.test(r.summary));
      assert.doesNotMatch(r.summary, /\bnot paid\b/i);
    },
    { VET402_PAYMENT_JOURNAL: journalDir, VOUCH_SESSION_MAX_USD: "0.005" },
  );
});

test("pay_if_trusted: session cap on body two after body one cut answers not_paid without naming body one", async () => {
  const w: Any = createOfficialWorld();
  const journalDir = vet402TmpDir("mcp-body-cap");
  const cap = { VET402_PAYMENT_JOURNAL: journalDir, VOUCH_SESSION_MAX_USD: "0.01" };
  await session(w, async (call) => {
    const first = await call("pay_if_trusted", { ...postJsonTrusted(w, '{"q":"one"}'), amountUsd: 0.01 });
    assert.equal(first.payment_state, "paid");
    assert.match(first.summary, /broke off|money moved/i);
    const other = await call("pay_if_trusted", { ...postJsonTrusted(w, '{"q":"two"}'), amountUsd: 0.01 });
    assert.equal(other.payment_state, "not_paid");
    assert.match(other.summary, /Session cumulative cap exceeded/);
    assert.doesNotMatch(other.summary, /earlier call already paid|An earlier call already paid/i);
  }, cap);
  assert.equal(w.moved(), PRICE);
});

test("pay_if_trusted: session cap on body one retry after cut still reports the first payment in the same process", async () => {
  const w: Any = createOfficialWorld();
  await session(w, async (call) => {
    const body = postJsonTrusted(w, '{"q":"one"}');
    assert.equal((await call("pay_if_trusted", { ...body, amountUsd: 0.01 })).payment_state, "paid");
    const again = await call("pay_if_trusted", { ...body, amountUsd: 0.01 });
    assert.notEqual(again.payment_state, "not_paid");
    assert.match(again.summary, /Session cumulative cap exceeded|earlier call already paid|An earlier call already paid/i);
  }, { VOUCH_SESSION_MAX_USD: "0.01" });
});

test("pay_if_trusted: session cap on body two after body one cut answers not_paid in a new process with the journal", async () => {
  const w: Any = createOfficialWorld();
  const journalDir = vet402TmpDir("mcp-body-cap-r");
  const seedEnv = { VET402_PAYMENT_JOURNAL: journalDir, VOUCH_SESSION_MAX_USD: "0.05" };
  await session(w, async (call) => {
    assert.equal((await call("pay_if_trusted", { ...postJsonTrusted(w, '{"q":"one"}'), amountUsd: 0.01 })).payment_state, "paid");
  }, seedEnv);
  await session(w, async (call) => {
    const r = await call("pay_if_trusted", { ...postJsonTrusted(w, '{"q":"two"}'), amountUsd: 0.01 });
    assert.equal(r.payment_state, "not_paid");
    assert.match(r.summary, /Session cumulative cap exceeded/);
    assert.doesNotMatch(r.summary, /earlier call already paid|An earlier call already paid/i);
  }, { VET402_PAYMENT_JOURNAL: journalDir, VOUCH_SESSION_MAX_USD: "0.005" });
});

test("createMcpBoundedFetch: a finished non-vet402 fetch does not keep the process alive", async () => {
  const boundedPath = resolve("packages/mcp-server/dist/mcp-bounded-fetch.js");
  const script = `
    import { createMcpBoundedFetch } from ${JSON.stringify(boundedPath)};
    const f = createMcpBoundedFetch("https://vet402.com/api/v1", 20000, async () => new Response("ok"));
    await f("https://seller.example/ping", { method: "GET" });
  `;
  await new Promise<void>((done, fail) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: "ignore" });
    const killer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // already ended
      }
      fail(new Error("child still running after 3000ms"));
    }, 3000);
    killer.unref?.();
    child.once("exit", (code) => {
      clearTimeout(killer);
      if (code === 0) done();
      else fail(new Error(`exit ${code}`));
    });
  });
});
