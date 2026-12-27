import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  fetchSellerWellKnown,
  wellKnownResources,
  wellKnownResourceEntries,
  catalogItemFrom402,
  classifyHttpMethodIn402,
  httpMethodDeclaredIn402,
} from "@/lib/observatory/seller-well-known";
import { parseCatalogItem } from "@/lib/observatory/catalog-source";
import { SELLER_WELL_KNOWN_HOSTS, sellerWellKnownPublicUrl } from "@/lib/observatory/listing-sources";

const fx = JSON.parse(readFileSync(join(__dirname, "fixtures/seller-well-known-aigora-2026-12-10.json"), "utf8"));
const apixFx = JSON.parse(readFileSync(join(__dirname, "fixtures/seller-well-known-apix402data-2026-12-21.json"), "utf8"));
const aembFx = JSON.parse(readFileSync(join(__dirname, "fixtures/seller-well-known-aemb-2026-12-27.json"), "utf8"));
const priorFx = JSON.parse(readFileSync(join(__dirname, "fixtures/seller-well-known-priorseal-2026-12-27.json"), "utf8"));
const b64 = Buffer.from(JSON.stringify(fx.paymentRequired)).toString("base64");

const apixAccepts = (amount: string, payTo = "0x76E142933e3ca09d3108BFa02facfEc7abD879ff") => [
  {
    scheme: "exact",
    network: "eip155:8453",
    amount,
    asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    payTo,
    maxTimeoutSeconds: 300,
    extra: { name: "USD Coin", version: "2" },
  },
];

const live402 = (url: string, amount: string, payTo?: string) =>
  new Response("{}", {
    status: 402,
    headers: {
      "payment-required": Buffer.from(
        JSON.stringify({
          x402Version: 2,
          resource: url,
          accepts: apixAccepts(amount, payTo),
          extensions: { bazaar: { info: { input: { type: "http", method: "GET" } } } },
        }),
      ).toString("base64"),
    },
  });

test("well-known は同じホストの https だけを取る（他ホスト・http は捨てる）", () => {
  assert.deepEqual(wellKnownResources("agents.aigora.org", fx.wellKnown), [
    "https://agents.aigora.org/extract",
    "https://agents.aigora.org/x/search",
  ]);
  assert.deepEqual(wellKnownResources("agents.aigora.org", { resources: "nope" }), []);
});

test("resource URL の userinfo・明示ポート・fragment は書き換えずにその1件を捨てる", () => {
  const body = {
    resources: [
      "https://user:s3cret@apix402data.com/api/census",
      "https://apix402data.com:8443/api/census",
      "https://apix402data.com:443/api/census",
      "https://apix402data.com/api/census#frag",
      "https://apix402data.com/api/ok",
    ],
  };
  const entries = wellKnownResourceEntries("apix402data.com", body);
  assert.deepEqual(
    entries.map((e) => e.url),
    ["https://apix402data.com/api/ok"],
  );
  assert.equal(
    entries.some((e) => e.url.includes("s3cret") || e.url.includes("user:") || e.url.includes(":8443") || e.url.includes("#frag")),
    false,
  );
});

test("https でない URL と許可ホスト以外は捨て、ホスト名の部分一致では通さない", () => {
  const entries = wellKnownResourceEntries("apix402data.com", {
    resources: [
      "http://apix402data.com/api/census",
      "https://evil.apix402data.com/api/census",
      "https://apix402data.com.evil.example/api/census",
      "https://APIX402DATA.COM/api/census",
    ],
  });
  assert.deepEqual(
    entries.map((e) => e.url),
    ["https://apix402data.com/api/census"],
  );
});

test("捨てた URL の理由を数え、userinfo の値は結果にもログ用の文言にも出さない", async () => {
  const logs: string[] = [];
  const orig = console.error;
  console.error = (...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  };
  try {
    const r = await fetchSellerWellKnown({
      hosts: ["apix402data.com"],
      fetchImpl: async (url) => {
        if (url.endsWith("/.well-known/x402")) {
          return new Response(
            JSON.stringify({
              resources: [
                {
                  resource: "https://user:s3cret@apix402data.com/api/census",
                  method: "GET",
                  accepts: apixAccepts("1000"),
                },
                {
                  resource: "https://apix402data.com/api/ok",
                  method: "GET",
                  accepts: apixAccepts("1000"),
                },
              ],
            }),
            { status: 200 },
          );
        }
        return live402(url, "1000");
      },
    });
    assert.equal(r.items.length, 1);
    assert.equal(r.items[0]?.resourceUrl, "https://apix402data.com/api/ok");
    assert.equal(JSON.stringify(r).includes("s3cret"), false);
    assert.ok((r.rejectedByReason?.userinfo ?? 0) >= 1);
    assert.equal(logs.join("\n").includes("s3cret"), false);
    assert.equal(logs.join("\n").includes("user:s3cret"), false);
  } finally {
    console.error = orig;
  }
});

test("GET で 402 を返しても tool.method が POST なら POST で載る", () => {
  const url = "https://a-identity.xyz/api/celo/tools/risk_check";
  const body = {
    x402Version: 2,
    resource: url,
    tool: { method: "POST /api/celo/tools/risk_check" },
    accepts: apixAccepts("10000", "0x9478B729d8FE37575fE79FDe6259e0179a839d15"),
  };
  assert.equal(httpMethodDeclaredIn402(body), "POST");
  const item = catalogItemFrom402(url, body, "GET");
  assert.ok(item);
  assert.equal(item.method, "POST");
});

test("tool.method が DELETE・空・数・長い文字列・POSTX のとき推測で載せない", () => {
  const base = { x402Version: 2, resource: "https://ex.example/r", accepts: apixAccepts("1") };
  assert.equal(classifyHttpMethodIn402({ ...base, tool: { method: "DELETE /x" } }).kind, "rejected");
  assert.equal(classifyHttpMethodIn402({ ...base, tool: { method: "" } }).kind, "rejected");
  assert.equal(classifyHttpMethodIn402({ ...base, tool: { method: 42 } }).kind, "rejected");
  assert.equal(classifyHttpMethodIn402({ ...base, tool: { method: "POSTX /a" } }).kind, "rejected");
  const long = `POST ${"a".repeat(200)}`;
  assert.equal(classifyHttpMethodIn402({ ...base, tool: { method: long } }).kind, "rejected");
  assert.equal(httpMethodDeclaredIn402({ ...base, tool: { method: "DELETE /x" } }), null);
  assert.equal(catalogItemFrom402("https://ex.example/r", { ...base, tool: { method: "DELETE /x" } }, "GET"), null);
});

test("402 で tool.method が DELETE の行は載せず method_rejected を数える", async () => {
  const bad = { ...fx.paymentRequired, tool: { method: "DELETE /x" } };
  const badB64 = Buffer.from(JSON.stringify(bad)).toString("base64");
  const r = await fetchSellerWellKnown({
    hosts: ["apix402data.com"],
    fetchImpl: async (url) => {
      if (url.endsWith("/.well-known/x402")) {
        return new Response(JSON.stringify({ resources: apixFx.resources }), { status: 200 });
      }
      return new Response("{}", { status: 402, headers: { "payment-required": badB64 } });
    },
  });
  assert.equal(r.items.length, 0);
  assert.ok((r.rejectedByReason?.method_rejected ?? 0) >= 1);
});

test("bazaar と tool.method が食い違うとき拒否する", () => {
  const body = {
    x402Version: 2,
    resource: "https://ex.example/r",
    accepts: apixAccepts("1"),
    extensions: { bazaar: { info: { input: { method: "GET" } } } },
    tool: { method: "POST /api/celo/tools/risk_check" },
  };
  assert.equal(classifyHttpMethodIn402(body).kind, "rejected");
});

test("parseCatalogItem の method が宣言と違っても catalogItemFrom402 は宣言で上書きする", () => {
  const url = "https://ex.example/r";
  const body = {
    x402Version: 2,
    resource: url,
    metadata: { method: "GET" },
    tool: { method: "POST /x" },
    accepts: apixAccepts("1"),
  };
  assert.equal(parseCatalogItem(body).method, "GET", "the shared parser reads the other method here");
  const item = catalogItemFrom402(url, body, "GET");
  assert.ok(item);
  assert.equal(item.method, "POST");
});

test("402 の本文を目録の 1 件にする（Celo・POST・payTo）", () => {
  const item = catalogItemFrom402("https://agents.aigora.org/extract", fx.paymentRequired);
  if (!item) assert.fail("expected item");
  assert.equal(item.resourceUrl, "https://agents.aigora.org/extract");
  assert.equal(item.network, "eip155:42220");
  assert.equal(item.method, "POST");
  assert.match(item.payTo ?? "", /^0x[0-9a-f]{40}$/);
});

test("既定の seller well-known ホスト一覧", () => {
  assert.deepEqual(SELLER_WELL_KNOWN_HOSTS, ["agents.aigora.org", "apix402data.com", "aemb.pro", "priorseal.xyz"]);
  assert.equal(sellerWellKnownPublicUrl("agents.aigora.org"), "https://agents.aigora.org/.well-known/x402");
  assert.equal(sellerWellKnownPublicUrl("apix402data.com"), "https://apix402data.com/.well-known/x402");
  assert.equal(sellerWellKnownPublicUrl("aemb.pro"), "https://aemb.pro/.well-known/x402.json");
  assert.equal(sellerWellKnownPublicUrl("priorseal.xyz"), "https://priorseal.xyz/.well-known/x402");
});

test("resource と url が両方あるとき resource を先に使う", () => {
  const entries = wellKnownResourceEntries("aemb.pro", {
    resources: [
      {
        resource: "https://aemb.pro/from-resource",
        url: "https://aemb.pro/from-url",
      },
    ],
  });
  assert.deepEqual(entries.map((e) => e.url), ["https://aemb.pro/from-resource"]);
});

test("aemb の url 欄だけの項目を読む", () => {
  const entries = wellKnownResourceEntries("aemb.pro", aembFx);
  assert.deepEqual(entries.map((e) => e.url), [
    "https://aemb.pro/v1/check/ping",
    "https://aemb.pro/v1/markets/compute/spot",
  ]);
  assert.equal(entries[1]?.method, "GET");
});

test("priorseal の resource 行を読む", () => {
  const entries = wellKnownResourceEntries("priorseal.xyz", priorFx);
  assert.deepEqual(entries.map((e) => e.url), ["https://priorseal.xyz/v1/verified-action"]);
  assert.equal(entries[0]?.method, "GET");
});

test("url 欄が別ホスト・http・userinfo・port・fragment なら捨てる", () => {
  const entries = wellKnownResourceEntries("aemb.pro", {
    resources: [
      { url: "http://aemb.pro/v1/bad" },
      { url: "https://evil.aemb.pro/v1/bad" },
      { url: "https://user:secret@aemb.pro/v1/bad" },
      { url: "https://aemb.pro:8443/v1/bad" },
      { url: "https://aemb.pro/v1/bad#frag" },
      { url: "https://aemb.pro/v1/ok" },
    ],
  });
  assert.deepEqual(entries.map((e) => e.url), ["https://aemb.pro/v1/ok"]);
});

test("aemb.pro は /.well-known/x402.json だけを読み拡張子なしは試さない", async () => {
  const calls: string[] = [];
  await fetchSellerWellKnown({
    hosts: ["aemb.pro"],
    fetchImpl: async (url, init) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url === sellerWellKnownPublicUrl("aemb.pro")) {
        return new Response(JSON.stringify(aembFx), { status: 200 });
      }
      if (url === "https://aemb.pro/.well-known/x402") return new Response(JSON.stringify({ resources: [] }), { status: 200 });
      return live402(url, "1000");
    },
  });
  assert.ok(calls.some((c) => c.includes("x402.json")));
  assert.ok(!calls.some((c) => c.endsWith("/.well-known/x402") && !c.includes(".json")));
});

test("aemb.pro で manifest が 404 なら不完全で、拡張子なしは取らない", async () => {
  const calls: string[] = [];
  const r = await fetchSellerWellKnown({
    hosts: ["aemb.pro"],
    fetchImpl: async (url, init) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      return new Response("x", { status: 404 });
    },
  });
  assert.deepEqual(calls, ["GET https://aemb.pro/.well-known/x402.json"]);
  assert.equal(r.hostComplete["aemb.pro"], false);
  assert.equal(r.items.length, 0);
});

test("aemb.pro の manifest が壊れた JSON なら不完全で、拡張子なしは取らない", async () => {
  const calls: string[] = [];
  const r = await fetchSellerWellKnown({
    hosts: ["aemb.pro"],
    fetchImpl: async (url, init) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      return new Response("{", { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  assert.deepEqual(calls, ["GET https://aemb.pro/.well-known/x402.json"]);
  assert.equal(r.hostComplete["aemb.pro"], false);
  assert.equal(r.items.length, 0);
});

test("aemb.pro の resources が空なら不完全で、拡張子なしは取らない", async () => {
  const calls: string[] = [];
  const r = await fetchSellerWellKnown({
    hosts: ["aemb.pro"],
    fetchImpl: async (url, init) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      return new Response(JSON.stringify({ resources: [] }), { status: 200 });
    },
  });
  assert.deepEqual(calls, ["GET https://aemb.pro/.well-known/x402.json"]);
  assert.equal(r.hostComplete["aemb.pro"], false);
  assert.equal(r.items.length, 0);
});

test("aemb.pro の url が1件でも別ホストなら不完全で、良い URL だけ残る", async () => {
  const ok = "https://aemb.pro/v1/ok";
  const r = await fetchSellerWellKnown({
    hosts: ["aemb.pro"],
    fetchImpl: async (url) => {
      if (url === "https://aemb.pro/.well-known/x402.json") {
        return new Response(
          JSON.stringify({
            resources: [{ url: "https://evil.example/v1/bad" }, { url: ok }],
          }),
          { status: 200 },
        );
      }
      return live402(url, "1000");
    },
  });
  assert.equal(r.rejectedByReason.host, 1);
  assert.equal(r.hostComplete["aemb.pro"], false);
  assert.equal(r.items.length, 1);
});

test("aemb.pro が 404 でも agents.aigora.org は従来の URL のまま完全", async () => {
  const calls: string[] = [];
  const aigoraUrl = "https://agents.aigora.org/v1/keep";
  const r = await fetchSellerWellKnown({
    hosts: ["agents.aigora.org", "aemb.pro"],
    fetchImpl: async (url, init) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url === "https://agents.aigora.org/.well-known/x402") {
        return new Response(
          JSON.stringify({ resources: [{ resource: aigoraUrl }] }),
          { status: 200 },
        );
      }
      if (url === aigoraUrl) return live402(url, "1000");
      return new Response("no", { status: 404 });
    },
  });
  assert.deepEqual(
    calls.filter((c) => c.includes("/.well-known/")),
    [
      "GET https://agents.aigora.org/.well-known/x402",
      "GET https://aemb.pro/.well-known/x402.json",
    ],
  );
  assert.equal(r.hostComplete["agents.aigora.org"], true);
  assert.equal(r.hostComplete["aemb.pro"], false);
  assert.equal(r.incompleteHosts.includes("agents.aigora.org"), false);
  assert.equal(r.incompleteHosts.includes("aemb.pro"), true);
  assert.equal(r.items.length, 1);
});

test("priorseal fixture は GET の 402 を1件取り込める", async () => {
  const probes: string[] = [];
  const r = await fetchSellerWellKnown({
    hosts: ["priorseal.xyz"],
    fetchImpl: async (url, init) => {
      if (url === sellerWellKnownPublicUrl("priorseal.xyz")) return new Response(JSON.stringify(priorFx), { status: 200 });
      probes.push(`${init?.method ?? "GET"} ${url}`);
      return live402(url, "120000", "0x5FBbbCbF2Ade44F5c604E5E55f11945E1ADdD231");
    },
  });
  assert.equal(r.items.length, 1);
  assert.equal(r.hostComplete?.["priorseal.xyz"], true);
  assert.deepEqual(probes, ["GET https://priorseal.xyz/v1/verified-action"]);
});

test("apix402data の fixture は accepts 付き resources の URL を読む（価格は 402 だけ）", () => {
  const entries = wellKnownResourceEntries("apix402data.com", apixFx);
  assert.equal(entries.length, apixFx.resources.length);
  const row = apixFx.resources[0] as { resource: string; method: string; accepts: unknown[] };
  assert.equal(entries[0]?.url, new URL(row.resource).toString());
  const item = parseCatalogItem({ ...row, resource: entries[0]!.url });
  assert.equal(item.method, "GET");
  assert.match(item.payTo ?? "", /^0x[0-9a-f]{40}$/);
  assert.ok(item.network?.startsWith("eip155:"));
});

test("accepts 付きの行でも未払いを1回送り、402 なら実物の accepts を採る", async () => {
  const calls: string[] = [];
  const r = await fetchSellerWellKnown({
    hosts: ["apix402data.com"],
    fetchImpl: async (url, init) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith("/.well-known/x402")) {
        return new Response(
          JSON.stringify({
            resources: [
              {
                resource: "https://apix402data.com/v1/intel/demand",
                method: "GET",
                accepts: apixAccepts("100000"),
                extensions: { bazaar: { info: { input: { type: "http", method: "GET" } } } },
              },
            ],
          }),
          { status: 200 },
        );
      }
      return live402(url, "250000");
    },
  });
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0]?.priceAmount, "250000");
  const probes = calls.filter((c) => !c.includes("/.well-known/x402"));
  assert.equal(probes.length, 1);
  assert.equal(probes[0], "GET https://apix402data.com/v1/intel/demand");
});

test("402 以外の応答では新規に取り込まない", async () => {
  const r = await fetchSellerWellKnown({
    hosts: ["apix402data.com"],
    fetchImpl: async (url) => {
      if (url.endsWith("/.well-known/x402")) {
        return new Response(
          JSON.stringify({
            resources: [
              {
                resource: "https://apix402data.com/api/census",
                method: "GET",
                accepts: apixAccepts("1000000"),
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("free tier", { status: 200 });
    },
  });
  assert.equal(r.items.length, 0);
  assert.equal(r.hostComplete?.["apix402data.com"], false);
  assert.equal(r.complete, false);
});

test("Promise.race で先に切れた fetch の遅い拒否は unhandledRejection にならない", async () => {
  let rejections = 0;
  const onRejection = () => {
    rejections += 1;
  };
  process.on("unhandledRejection", onRejection);
  try {
    const r = await fetchSellerWellKnown({
      hosts: ["agents.aigora.org"],
      hostDeadlineMs: 25,
      fetchImpl: async (url) => {
        if (url.endsWith("/.well-known/x402")) {
          await new Promise((resolve) => setTimeout(resolve, 120));
          return new Response(JSON.stringify({ resources: [] }), { status: 200 });
        }
        return new Response("{}", { status: 200 });
      },
    });
    assert.equal(r.hostComplete?.["agents.aigora.org"], false);
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(rejections, 0);
  } finally {
    process.off("unhandledRejection", onRejection);
  }
});

test("apix402data fixture は各行を1回ずつ未払いで叩き、402 なら9件取り込める", async () => {
  const probes: string[] = [];
  const r = await fetchSellerWellKnown({
    hosts: ["apix402data.com"],
    fetchImpl: async (url, init) => {
      if (url.endsWith("/.well-known/x402")) return new Response(JSON.stringify(apixFx), { status: 200 });
      probes.push(`${init?.method ?? "GET"} ${url}`);
      const row = (apixFx.resources as { resource: string; method: string; accepts: { amount: string }[] }[]).find(
        (x) => x.resource === url,
      );
      return live402(url, row?.accepts[0]?.amount ?? "1");
    },
  });
  assert.equal(r.totalCount, apixFx.resources.length);
  assert.equal(r.fetchedCount, apixFx.resources.length);
  assert.equal(r.complete, true);
  assert.equal(r.items.length, apixFx.resources.length);
  assert.equal(probes.length, apixFx.resources.length);
});

test("1ホストの失敗はほかのホストの取り込みを止めない", async () => {
  const r = await fetchSellerWellKnown({
    hosts: ["agents.aigora.org", "apix402data.com"],
    fetchImpl: async (url, init) => {
      if (url === "https://agents.aigora.org/.well-known/x402") return new Response("down", { status: 500 });
      if (url === "https://apix402data.com/.well-known/x402") return new Response(JSON.stringify(apixFx), { status: 200 });
      if (url.startsWith("https://apix402data.com/")) {
        const row = (apixFx.resources as { resource: string; accepts: { amount: string }[] }[]).find((x) => x.resource === url);
        return live402(url, row?.accepts[0]?.amount ?? "1");
      }
      return new Response("unexpected " + String(init?.method) + " " + url, { status: 500 });
    },
  });
  assert.equal(r.items.length, apixFx.resources.length);
  assert.ok(r.items.every((i) => i.resourceUrl.startsWith("https://apix402data.com/")));
  assert.deepEqual(r.incompleteHosts, ["agents.aigora.org"]);
  assert.equal(r.hostComplete?.["apix402data.com"], true);
  assert.equal(r.hostComplete?.["agents.aigora.org"], false);
});

test("1ホストの時間切れもほかのホストを止めない", async () => {
  const r = await fetchSellerWellKnown({
    hosts: ["agents.aigora.org", "apix402data.com"],
    hostDeadlineMs: 20,
    fetchImpl: async (url) => {
      if (url === "https://agents.aigora.org/.well-known/x402") {
        // AbortSignal を見ない。期限の Promise.race が無いと 200 が返り、この試験が落ちる。
        await new Promise((resolve) => setTimeout(resolve, 80));
        return new Response(JSON.stringify(fx.wellKnown), { status: 200 });
      }
      if (url === "https://apix402data.com/.well-known/x402") return new Response(JSON.stringify(apixFx), { status: 200 });
      if (url.startsWith("https://agents.aigora.org/")) {
        return new Response("{}", {
          status: 402,
          headers: { "payment-required": b64 },
        });
      }
      const row = (apixFx.resources as { resource: string; accepts: { amount: string }[] }[]).find((x) => x.resource === url);
      return live402(url, row?.accepts[0]?.amount ?? "1");
    },
  });
  assert.equal(r.items.length, apixFx.resources.length);
  assert.equal(r.hostComplete?.["agents.aigora.org"], false);
  assert.equal(r.hostComplete?.["apix402data.com"], true);
  assert.ok(r.items.every((i) => i.resourceUrl.startsWith("https://apix402data.com/")));
});

test("1ホストの要求数に上限があり、超えた分はそのホストを不完全にする", async () => {
  const calls: string[] = [];
  const resources = Array.from({ length: 5 }, (_, i) => ({
    resource: `https://apix402data.com/api/r${i}`,
    method: "GET",
    accepts: apixAccepts("1000"),
    extensions: { bazaar: { info: { input: { type: "http", method: "GET" } } } },
  }));
  const r = await fetchSellerWellKnown({
    hosts: ["apix402data.com"],
    maxRequestsPerHost: 3,
    fetchImpl: async (url, init) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith("/.well-known/x402")) return new Response(JSON.stringify({ resources }), { status: 200 });
      return live402(url, "1000");
    },
  });
  assert.ok(calls.length <= 3);
  assert.ok(r.items.length < 5);
  assert.equal(r.hostComplete?.["apix402data.com"], false);
});

test("GET が 200 の説明でも POST の 402 で取れる・1 つ読めないと complete=false", async () => {
  const calls: string[] = [];
  const fetchImpl = async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${url}`);
    if (url.endsWith("/.well-known/x402")) return new Response(JSON.stringify(fx.wellKnown), { status: 200 });
    if (url.endsWith("/x/search")) return new Response("down", { status: 500 });
    if ((init?.method ?? "GET") === "GET") return new Response("{}", { status: 200 });
    return new Response("{}", { status: 402, headers: { "payment-required": b64 } });
  };
  const r = await fetchSellerWellKnown({ fetchImpl, hosts: ["agents.aigora.org"] });
  assert.equal(r.totalCount, 2);
  assert.equal(r.fetchedCount, 1);
  assert.equal(r.complete, false);
  assert.equal(r.items.length, 1);
  assert.ok(calls.includes("POST https://agents.aigora.org/extract"));
  assert.ok(!calls.some((c) => c.includes("evil.example")));
});

test("well-known が読めないホストは complete=false で delist を出させない", async () => {
  const r = await fetchSellerWellKnown({ fetchImpl: async () => new Response("x", { status: 404 }), hosts: ["agents.aigora.org"] });
  assert.equal(r.complete, false);
  assert.equal(r.items.length, 0);
});

test("method の宣言が無い項目は GET が 503 でも POST の 402 を取り込む", async () => {
  const calls: string[] = [];
  const r = await fetchSellerWellKnown({
    hosts: ["agents.aigora.org"],
    fetchImpl: async (url, init) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith("/.well-known/x402")) {
        return new Response(JSON.stringify({ resources: ["https://agents.aigora.org/extract"] }), { status: 200 });
      }
      if ((init?.method ?? "GET") === "GET") return new Response("down", { status: 503 });
      return new Response("{}", { status: 402, headers: { "payment-required": b64 } });
    },
  });
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0]?.resourceUrl, "https://agents.aigora.org/extract");
  assert.ok(calls.includes("GET https://agents.aigora.org/extract"));
  assert.ok(calls.includes("POST https://agents.aigora.org/extract"));
  assert.equal(r.hostComplete?.["agents.aigora.org"], true);
});

test("method の宣言が無い項目は GET が例外なら POST を試さない", async () => {
  const calls: string[] = [];
  const r = await fetchSellerWellKnown({
    hosts: ["agents.aigora.org"],
    fetchImpl: async (url, init) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith("/.well-known/x402")) {
        return new Response(JSON.stringify({ resources: ["https://agents.aigora.org/extract"] }), { status: 200 });
      }
      if ((init?.method ?? "GET") === "GET") throw new Error("socket hang up");
      return new Response("{}", { status: 402, headers: { "payment-required": b64 } });
    },
  });
  assert.equal(r.items.length, 0);
  assert.equal(calls.some((c) => c.startsWith("POST ")), false);
  assert.equal(r.hostComplete?.["agents.aigora.org"], false);
});

test("method の宣言が無い項目は GET が時間切れなら POST を試さない", async () => {
  const calls: string[] = [];
  const r = await fetchSellerWellKnown({
    hosts: ["agents.aigora.org"],
    fetchImpl: async (url, init) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith("/.well-known/x402")) {
        return new Response(JSON.stringify({ resources: ["https://agents.aigora.org/extract"] }), { status: 200 });
      }
      if ((init?.method ?? "GET") === "GET") {
        const err = new Error("The operation was aborted due to timeout");
        err.name = "TimeoutError";
        throw err;
      }
      return new Response("{}", { status: 402, headers: { "payment-required": b64 } });
    },
  });
  assert.equal(calls.some((c) => c.startsWith("POST ")), false);
  assert.equal(r.items.length, 0);
  assert.equal(r.hostComplete?.["agents.aigora.org"], false);
});

test("DELETE 宣言の項目には未払い要求を送らず manifest の 1 回だけ", async () => {
  const calls: string[] = [];
  const r = await fetchSellerWellKnown({
    hosts: ["apix402data.com"],
    fetchImpl: async (url, init) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith("/.well-known/x402")) {
        return new Response(
          JSON.stringify({
            resources: [{ resource: "https://apix402data.com/api/census", method: "DELETE", accepts: apixAccepts("1000") }],
          }),
          { status: 200 },
        );
      }
      return live402(url, "1000");
    },
  });
  assert.equal(r.items.length, 0);
  assert.equal(calls.length, 1);
  assert.ok(calls[0]!.endsWith("/.well-known/x402"));
  assert.ok((r.rejectedByReason?.method ?? 0) >= 1);
  assert.equal(r.hostComplete?.["apix402data.com"], false);
});

test("hosts が空配列のとき complete は false", async () => {
  const r = await fetchSellerWellKnown({ hosts: [] });
  assert.equal(r.complete, false);
  assert.equal(r.items.length, 0);
});

test("1 ホストの manifest が 50 件を超えたら complete=false", async () => {
  const resources = Array.from({ length: 51 }, (_, i) => ({
    resource: `https://cap.example/r${i}`,
    method: "GET",
  }));
  const r = await fetchSellerWellKnown({
    hosts: ["cap.example"],
    fetchImpl: async (url) => {
      if (url.endsWith("/.well-known/x402")) {
        return new Response(JSON.stringify({ resources }), { status: 200 });
      }
      return new Response("{}", {
        status: 402,
        headers: {
          "payment-required": Buffer.from(
            JSON.stringify({
              x402Version: 2,
              resource: url,
              accepts: apixAccepts("1000"),
              extensions: { bazaar: { info: { input: { type: "http", method: "GET" } } } },
            }),
          ).toString("base64"),
        },
      });
    },
  });
  assert.equal(r.complete, false);
  assert.equal(r.hostComplete?.["cap.example"], false);
  assert.ok(r.items.length <= 50);
});

test("既定の fetchImpl は safeFetch を使う", () => {
  const src = readFileSync(join(__dirname, "../src/lib/observatory/seller-well-known.ts"), "utf8");
  assert.ok(src.includes('safeFetch(u, i, { httpsOnly: true, crossOriginBody: "refuse" })'), "default fetch must go through safeFetch");
  assert.ok(!src.includes('redirect: "follow"'), 'redirect: "follow" must be gone');
});
