// GET /api/v1/find の 400 の allowed は、口が実際に読む名前の全部（2026-12-28）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleFind, type FindDeps } from "@/lib/find/find-handler";
import { FIND_QUERY_DISCOVERY, freeFindQueryKeys } from "@/lib/find/find-discovery-query";
import { servedOpenApi } from "@/lib/docs/served-openapi";
import { NextRequest } from "next/server";
import { GET } from "@/app/api/v1/find/route";

delete process.env.DATABASE_URL;
delete process.env.PROTECT_RANKING_BLEND_ENABLED;
process.env.PROXY_HEADER_SOURCE = "generic";
const FREE = { allowLimit: true, completeUrl: true, shortRule: true } as const;
const deps = { db: null, findAlternatives: async () => ({ fetchedAt: "2026-12-28T00:00:00.000Z", listings: [] }), payWithRecords: async () => new Map(), declaredSchemas: async () => new Map() } as unknown as FindDeps;
const ask = (query: string) => handleFind(new Request(`https://vet402.com/api/v1/find?${query}`), deps, FREE);
const allowedOf = async (query: string) => ((await (await ask(query)).json()) as { allowed: string[] }).allowed;
const LIST = ["url", "q", "pay_network", "pay_asset", "call", "max_usd", "network", "limit", "explain"];

test("allowed は、どの 400 でも同じ全部の名前を言う", async () => {
  for (const q of ["q=weather&nope=1", "q=ab", "limit=3", "url=https://a.example/x&q=weather", "q=weather&network=base&pay_network=solana", "q=weather&q=news"]) assert.deepEqual(await allowedOf(q), LIST, q);
  // 名前の間違いだけを送った時の答え（route が先に返す）も同じ。
  const res = await GET(new NextRequest("https://vet402.com/api/v1/find?query=weather"));
  assert.equal(res.status, 400);
  assert.deepEqual(((await res.json()) as { allowed: string[] }).allowed, LIST);
});

test("口が読む名前は allowed に全部ある（読んだ名前を記録して比べる）", async () => {
  const QUERIES = ["q=weather", "url=https://a.example/weather", "q=weather&limit=2&explain=1", "q=weather&max_usd=0.01&pay_network=base&pay_asset=USDC&call=plain_get"];
  // 先に 1 回通す。途中で読み込む module の住所を、試験の道具が URLSearchParams で読むため。
  for (const q of QUERIES) assert.equal((await ask(q)).status, 200, q);
  const read = new Set<string>();
  const proto = URLSearchParams.prototype;
  const saved = { get: proto.get, getAll: proto.getAll, has: proto.has };
  for (const m of ["get", "getAll", "has"] as const) {
    (proto as unknown as Record<string, unknown>)[m] = function (this: URLSearchParams, name: string, ...rest: unknown[]) {
      read.add(name);
      return (saved[m] as (...a: unknown[]) => unknown).call(this, name, ...rest);
    };
  }
  try {
    for (const q of QUERIES) assert.equal((await ask(q)).status, 200, q);
  } finally {
    Object.assign(proto, saved);
  }
  const known: string[] = [...LIST, ...FIND_QUERY_DISCOVERY];
  assert.deepEqual([...read].filter((n) => !known.includes(n)), []);
  assert.deepEqual(LIST.filter((n) => !read.has(n)), [], "allowed にあるのに読まない名前");
});

test("allowed の名前は、送っても「読まない名前」とは言われない。openapi の引数とも同じ", async () => {
  for (const name of LIST) {
    const body = (await (await ask(`${name}=x&nope=1`)).json()) as { not_read?: { name?: string }[] };
    if (body.not_read) assert.ok(!JSON.stringify(body.not_read).includes(`"${name}"`), name);
  }
  const spec = servedOpenApi() as unknown as { paths: Record<string, { get: { parameters: { name: string }[] } }> };
  const documented = spec.paths["/api/v1/find"]!.get.parameters.map((p) => p.name).filter((n) => !(FIND_QUERY_DISCOVERY as readonly string[]).includes(n));
  assert.deepEqual([...documented].sort(), [...LIST].sort());
});

test("上限や網の綴り違いには、上限や網の無い例を薦めない", async () => {
  const said = async (query: string) => ((await (await ask(query)).json()) as { message: string }).message;
  for (const name of ["maxUsd", "MAX_USD", "max-usd"]) assert.match(await said(`q=weather&${name}=0.01`), /To cap the price on one chain, send max_usd=0\.01&pay_network=eip155:8453 with q\./, name);
  assert.match(await said("q=weather&payNetwork=base"), /To pick a chain, send pay_network=eip155:8453&pay_asset=USDC with q\./);
});

test("発見の絞り込みは、使える時か送られた時だけ入る。有料の検索の allowed は変えない", async () => {
  assert.deepEqual(freeFindQueryKeys(new URLSearchParams("q=x")), LIST);
  for (const k of FIND_QUERY_DISCOVERY) assert.ok(freeFindQueryKeys(new URLSearchParams(`${k}=x`)).includes(k));
  const paid = await handleFind(new Request("https://vet402.com/api/v1/paid/find?q=weather&nope=1"), deps);
  assert.deepEqual(((await paid.json()) as { allowed: string[] }).allowed, ["url", "q"]);
});
