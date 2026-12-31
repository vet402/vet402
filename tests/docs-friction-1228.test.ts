// ============================================================
// AI が文書だけで使う時の引っかかり（2026-12-28・F07 F09 F16 F18 F19 F20 F27 F31 F33 F37 F41 F42）と、curl の引用符。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { OFF_BY_DEFAULT_ROUTES, routeIsOff } from "@/lib/docs/off-routes";
import { CORE_ROUTES, coreOpenApi } from "@/lib/docs/openapi-core";
import { OFF_SUMMARY_MARK, servedOpenApi, servedOpenApiText, servedOpenApiYaml } from "@/lib/docs/served-openapi";
import { renderApiMarkdown } from "@/lib/front-door/api-page";
import { didYouMean } from "@/lib/front-door/did-you-mean";
import { renderEntryMarkdown } from "@/lib/front-door/entry";
import { x402WellKnownDocument } from "@/lib/x402/well-known";
import { BNB_LEDGER_SCALE } from "@/lib/observatory/x402-payer";
import { STELLAR_LEDGER_SCALE } from "@/lib/observatory/stellar402-payer";
import { GET as yamlRoute } from "@/app/openapi.yaml/route";
import { GET as jsonRoute } from "@/app/openapi.json/route";
import { GET as coreRoute } from "@/app/openapi-core.json/route";

type Json = Record<string, unknown>;
type Op = { operationId?: string; summary?: string; description?: string; deprecated?: boolean; parameters?: Json[]; responses?: Record<string, Json>; requestBody?: Json; "x-vet402-status"?: string };
const { load } = createRequire(import.meta.url)("js-yaml") as { load: (s: string) => unknown };
const read = (f: string) => readFileSync(join(process.cwd(), f), "utf8");
const RAW = read("docs/openapi.yaml");
const canonical = load(RAW) as { paths: Record<string, Record<string, Op>>; components: { schemas: Record<string, { properties: Record<string, { description?: string }> }> } };
const METHODS = ["get", "post", "put", "patch", "delete"];
const operations = (spec: { paths: Record<string, Record<string, Op>> }) =>
  Object.entries(spec.paths).flatMap(([path, item]) => METHODS.filter((m) => item[m]).map((method) => ({ path, method, op: item[method]! })));
const tokens = (s: string) => s.length / 4;
const LLMS = read("public/llms.txt");

const ENV_OF: Record<string, string[]> = {
  "/api/v1/safe-pay/protect-eligibility": ["SAFE_PAY_PLAN_PROTECT_ENABLED"],
  "/api/v1/price-reference": ["PRICE_REFERENCE_ENABLED"],
  "/api/v1/price-reference/bulk": ["PRICE_REFERENCE_ENABLED", "PRICE_REFERENCE_BULK_ENABLED"],
  "/api/v1/mandate/verify": ["MANDATE_VERIFY_ENABLED"],
  "/api/v1/parent-order-ref/verify": ["PARENT_ORDER_REF_ENABLED"],
  "/api/v1/agent-trust": ["AGENT_TRUST_PROFILE_ENABLED"],
  "/api/v1/verify-agreed-terms": ["PROTECT_AGREED_TERMS_ENABLED"],
  "/api/v1/seller-attestation": ["SELLER_ATTESTATION_API_ENABLED"],
  "/api/v1/protect-bridge/declarations": ["PROTECT_DECLARATION_V2_ENABLED"],
  "/api/v1/protect-bridge/declaration-evaluate": ["PROTECT_DECLARATION_V2_ENABLED"],
  "/api/v1/protect-bridge/agreed-terms-evaluate": ["PROTECT_AGREED_TERMS_ENABLED"],
};
const ALL_ENV = [...new Set(Object.values(ENV_OF).flat())];
function withEnv<T>(set: Record<string, string>, fn: () => T): T {
  const before = ALL_ENV.map((k) => [k, process.env[k]] as const);
  for (const k of ALL_ENV) delete process.env[k];
  Object.assign(process.env, set);
  try {
    return fn();
  } finally {
    for (const [k, v] of before) if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

test("F07: 正典の印と旗の表が 1 対 1", () => {
  const marked = operations(canonical).filter(({ op }) => op["x-vet402-status"] === "off");
  assert.deepEqual(marked.map((o) => o.path).sort(), Object.keys(OFF_BY_DEFAULT_ROUTES).sort());
  assert.deepEqual(Object.keys(ENV_OF).sort(), Object.keys(OFF_BY_DEFAULT_ROUTES).sort());
  for (const { path, op } of operations(canonical)) {
    assert.equal(op.summary!.startsWith(OFF_SUMMARY_MARK), op["x-vet402-status"] === "off", path);
  }
});

test("F07: 旗が下りている口は配らず、上げた口だけ印なしで戻る", () => {
  withEnv({}, () => {
    const spec = servedOpenApi() as typeof canonical;
    const want = Object.keys(canonical.paths).filter((p) => !(p in ENV_OF));
    assert.deepEqual(Object.keys(spec.paths), want);
    // 落とした口のほかは、正典と同じ値
    for (const p of want) assert.deepEqual(spec.paths[p], canonical.paths[p], p);
    assert.deepEqual(spec.components, canonical.components);
    for (const p of Object.keys(ENV_OF)) {
      assert.equal(renderApiMarkdown().includes(` ${p}:`), false, p);
      // 別の口（/agents/{id}/score など）は当ててよい。止まっている口そのものは勧めない。
      assert.equal(didYouMean(p.replace("/v1", ""), "GET")?.url.includes(`${p}`) ?? false, false, p);
    }
  });
  for (const [path, names] of Object.entries(ENV_OF)) {
    withEnv(Object.fromEntries(names.map((n) => [n, "true"])), () => {
      assert.equal(routeIsOff(path), false, path);
      const text = servedOpenApiText();
      const item = (load(text) as typeof canonical).paths[path]!;
      assert.ok(item, path);
      for (const op of Object.values(item)) {
        assert.equal(op.summary?.startsWith("["), false, path);
        assert.equal("x-vet402-status" in op, false, path);
      }
    });
  }
  // 最後の口を落としても、次の節（components）は残る
  const tail = servedOpenApiYaml("paths:\n  /a:\n    get: {}\n  /b:\n    get: {}\ncomponents:\n  x: 1\n", (p) => p === "/b");
  assert.deepEqual(load(tail), { paths: { "/a": { get: {} } }, components: { x: 1 } });
});

test("F41: 配る openapi に注釈行と日本語が無い。正典には注釈が残る", async () => {
  const yaml = await yamlRoute().text();
  assert.ok(/^\s*#/m.test(RAW));
  assert.doesNotMatch(yaml, /^\s*#/m);
  assert.doesNotMatch(yaml, /[\u3040-\u30ff\u4e00-\u9fff]/);
  assert.deepEqual(await jsonRoute().json(), JSON.parse(JSON.stringify(load(yaml))));
});

test("F18: 短い openapi は 7 口だけで 10,000 トークン以下。形が正しく、欄は正典と同じ", async () => {
  const text = await coreRoute().text();
  assert.ok(tokens(text) <= 10_000, `${tokens(text)}`);
  assert.ok(text.length / 3 <= 10_000, "3 文字 1 トークンの辛い見積もりでも収まる");
  const core = JSON.parse(text) as typeof canonical & { openapi: string; info: Json; servers: { url: string }[]; components: { securitySchemes: Json; schemas: Json } };
  assert.match(core.openapi, /^3\.1\.\d$/);
  assert.ok(core.info.title && core.info.version);
  assert.deepEqual(core.servers, [{ url: "https://vet402.com" }]);
  assert.deepEqual(Object.keys(core.paths).sort(), ["after-pay", "check", "check/presign", "decision", "find", "resolve", "track-record"].map((p) => `/api/v1/${p}`));
  const TYPES = new Set(["string", "number", "integer", "boolean", "object", "array", "null"]);
  const schemaOk = (s: Json, at: string): void => {
    if (typeof s.$ref === "string") {
      const target = s.$ref.replace(/^#\//, "").split("/").reduce<unknown>((o, k) => (o as Json)?.[k], core);
      assert.ok(target, `${at} ${s.$ref}`);
      return;
    }
    assert.equal("nullable" in s, false, `${at}: 3.1 に nullable は無い`);
    for (const t of [s.type ?? []].flat() as string[]) assert.ok(TYPES.has(t), `${at} ${t}`);
    if (s.enum) assert.ok(Array.isArray(s.enum) && s.enum.length > 0, at);
    if (s.pattern) assert.doesNotThrow(() => new RegExp(s.pattern as string), at);
    const props = (s.properties ?? {}) as Record<string, Json>;
    for (const r of (s.required ?? []) as string[]) assert.ok(r in props, `${at}: required ${r} が properties に無い`);
    for (const [k, v] of Object.entries(props)) schemaOk(v, `${at}.${k}`);
    if (s.items) schemaOk(s.items as Json, `${at}[]`);
  };
  const ids = new Set<string>();
  for (const { path, method, op } of operations(core)) {
    const real = canonical.paths[path]![method]!;
    assert.equal(CORE_ROUTES[path]!.method, method);
    assert.equal(op.operationId, real.operationId);
    ids.add(op.operationId!);
    assert.ok(op.description!.length > 30, path);
    assert.deepEqual(Object.keys(op.responses!), Object.keys(real.responses!), path);
    for (const [code, res] of Object.entries(op.responses!)) {
      assert.ok(typeof res.description === "string" && res.description.length > 0, `${path} ${code}`);
      const schema = ((res.content as Json | undefined)?.["application/json"] as Json | undefined)?.schema as Json | undefined;
      if (schema) schemaOk(schema, `${path} ${code}`);
    }
    for (const p of op.parameters ?? []) {
      const src = real.parameters!.find((r) => r.name === p.name)!;
      assert.deepEqual([p.in, p.required], [src.in, src.required === true], `${path} ${p.name}`);
      schemaOk(p.schema as Json, `${path} ${p.name}`);
    }
    if (real.requestBody) schemaOk(((op.requestBody!.content as Json)["application/json"] as Json).schema as Json, path);
  }
  assert.equal(ids.size, 7);
  for (const [n, s] of Object.entries(core.components.schemas)) schemaOk(s as Json, n);
  const check = core.components.schemas.Check as { properties: Record<string, Json> };
  for (const k of Object.keys(check.properties)) assert.ok(k in canonical.components.schemas.CheckSellerDocument!.properties, k);
  for (const k of ["recommendation", "reason_codes", "verified_terms", "record_url", "not_in_catalog"]) assert.ok(k in check.properties, k);
  assert.match(core.paths["/api/v1/check"]!.get!.description!, /WARN: hold/);
  // 入口から届く
  const at = LLMS.indexOf("https://vet402.com/openapi-core.json");
  assert.ok(at > 0 && at < LLMS.indexOf("\n## "), "llms.txt の冒頭に無い");
  for (const t of [renderEntryMarkdown(), renderApiMarkdown()]) assert.ok(t.includes("https://vet402.com/openapi-core.json"));
  // 旗が全部上がっても収まる
  assert.ok(withEnv(Object.fromEntries(ALL_ENV.map((k) => [k, "true"])), () => tokens(JSON.stringify(coreOpenApi(servedOpenApi())))) <= 10_000);
});

test("F18: 案内に書いた全体の大きさが実物と 10% 以内", async () => {
  const n = tokens(await jsonRoute().text());
  assert.ok(Math.abs(n - 155_000) < 15_500, `${n}`);
  const y = tokens(servedOpenApiText());
  assert.ok(Math.abs(y - 210_000) < 21_000, `yaml ${y}`);
});

test("F09: 額の単位を、台帳の倍率と同じ数で書く", () => {
  assert.equal(BNB_LEDGER_SCALE, 10n ** 12n);
  assert.equal(STELLAR_LEDGER_SCALE, 10n);
  for (const text of [
    read("public/.well-known/agent-skills/check-x402-before-paying/SKILL.md"),
    canonical.components.schemas.CheckSellerDocument!.properties.verified_terms!.description!,
    JSON.stringify(coreOpenApi(servedOpenApi())),
  ]) {
    assert.match(text, /by 10\^12 on BNB Chain and by 10 on Stellar before comparing/);
    assert.match(text, /6-decimal unit/);
  }
  // Hedera は台帳がドルの値で 402 が tinybar、XRPL は verified_terms が null。決まった倍率が無いので、比べ方を書かず止める。
  const stop = /On Hedera the amount is a dollar value and the 402 is in tinybars, so the two cannot be compared\. On XRPL `?verified_terms`? is null\. In both cases hold the payment and ask your user\./;
  for (const f of ["public/.well-known/agent-skills/check-x402-before-paying/SKILL.md", "docs/openapi.yaml", "data/listings/openapi.json", "public/llms.txt", "public/llms-full-prose.txt", "src/lib/mcp/schemas.ts", "src/lib/mcp/text.ts", "src/components/site/x402-answers.ts"]) {
    assert.match(read(f), stop, f);
    assert.doesNotMatch(read(f), /XRPL (?:divide|multiply)/i, f);
  }
});

test("F19: 大きな書き出しへの案内に、同じ行で大きさがある", () => {
  for (const [name, text] of [["llms.txt", LLMS.split("\n## Freshness")[0]!], ["llms-full", read("src/app/llms-full.txt/route.ts")]] as const) {
    for (const line of text.split("\n")) {
      if (!/\/(?:observatory\/(?:l0\/)?export\.csv|sellers\/export\.csv|policy\/pay-permissions\.yml|policy\/intent\.json|receipts\/YYYY-MM-DD\.jsonl)|\]\(https:\/\/vet402\.com\/api\/v1\/delivery\/sellers\.json\) \(|^- OpenAPI 3\.1, every/.test(line)) continue;
      assert.match(line, /about [\d.,]+ (?:MB|tokens)[^)]*do not load into a model/, `${name}: ${line.slice(0, 120)}`);
    }
  }
  assert.match(LLMS, /\]\(https:\/\/vet402\.com\/api\/v1\/delivery\/sellers\.json\) \(about/);
});

test("F20: docs の API と MCP の頁は、見出しのすぐ下で文字版を案内する", () => {
  for (const n of ["api", "mcp"]) {
    const page = read(`src/app/docs/${n}/page.tsx`);
    const h1 = page.indexOf("<h1 ");
    const link = page.indexOf(`href="/docs/${n}.md"`);
    assert.ok(link > h1 && link < page.indexOf("<QuickStart />"), n);
  }
});

test("F27: 払う前の問いに答える別の口は、要約の先頭で /check を勧め、使う時を言う", () => {
  const others = ["/api/v1/decision", "/api/v1/resources/{resourceId}/decision", "/api/v1/paid/check", "/api/v1/payees/{address}/score", "/api/v1/wallets/{address}/score", "/api/v1/agents/{agentId}/score", "/api/v1/scores/batch", "/api/v1/payees/{address}/verdict-fast"];
  for (const p of others) {
    const op = canonical.paths[p]!.get ?? canonical.paths[p]!.post!;
    assert.match(op.summary!, /^Use \/api\/v1\/check to decide before paying\. Use this only (?:when|if) \S/, p);
  }
});

test("F31: 全部の口に説明がある", () => {
  const bare = operations(canonical).filter(({ op }) => !(op.description ?? "").trim());
  assert.deepEqual(bare.map((o) => `${o.method} ${o.path}`), []);
});

test("F33: 頭に付ける形を curl で使う見本は -L つき", () => {
  for (const [n, t] of [["llms", LLMS], ["entry", renderEntryMarkdown()]] as const) {
    assert.match(t, /curl -sL 'https:\/\/vet402\.com\/https:\/\/api\.exa\.ai\/search'/, n);
  }
  assert.match(read("src/app/docs/api/page.tsx"), /<code>curl -sL<\/code>/);
});

test("F37: POST の口を URL だけで並べない", () => {
  const doc = x402WellKnownDocument();
  const pro = doc.resources.find((r) => r.includes("/billing/pro/keyless"))!;
  assert.ok(doc.instructions.startsWith(`Methods: every URL in resources takes GET except ${pro}, which takes POST.`));
  // 一覧の GET と POST が openapi と合う
  for (const r of doc.resources) {
    const path = new URL(r).pathname.replace(/0x[0-9a-fA-F]{40}/, "{address}");
    assert.deepEqual(METHODS.filter((m) => canonical.paths[path]?.[m]), [r === pro ? "post" : "get"], path);
  }
  for (const [n, t] of [["llms", LLMS], ["llms-full", read("src/app/llms-full.txt/route.ts").replace("${PRO_KEYLESS_PUBLIC_URL}", pro)]] as const) {
    assert.ok(t.includes(pro), n);
    assert.equal(t.split(pro).slice(0, -1).every((before) => before.endsWith("POST ")), true, n);
  }
});

test("F42: 配る文に社内の番号・節・環境変数の名前が無い", () => {
  const INNER = /\bP[0-3]-\d\b|\bE6\b|§|\bM30\b|[Pp]roduct spec|WINDOW_PLAN|AQ-\d{3}|\b(?!E_)[A-Z][A-Z0-9]*_(?:[A-Z0-9]+_)*(?:ENABLED|READ|SECRET|KEY|MIN|REVALIDATE|MS|DELIST|QUERY|ID|SIGNER|VERSION|WEIGHTS|USD)\b/;
  for (const bad of ["(P1-3)", "Draft: E6 trade", "spec §8.3", "PROTECT_RANKING_BLEND_ENABLED", "DECISION_CACHE_TTL_MS"]) assert.match(bad, INNER);
  const mcpText = read("src/lib/mcp/text.ts").split("\n").filter((l) => !/^\s*(?:\/\/|\/?\*)/.test(l)).join("\n");
  for (const [n, t] of [["openapi", servedOpenApiText()], ["llms.txt", LLMS], ["mcp/text.ts", mcpText]] as const) {
    assert.deepEqual(t.split("\n").filter((l) => INNER.test(l)).map((l) => l.trim().slice(0, 140)), [], n);
  }
});

/** curl の行（続きの行も繋ぐ）で、URL が二重引用符か裸で置かれている物。$ の展開が要る所は、その部分だけを "$VAR" にする。 */
function looseCurls(text: string): string[] {
  const lines = text.replace(/\\{1,2}(?:`,)?\n\s*`?/g, " ").replace(/\\"/g, '"').split("\n");
  return lines.filter((l) => {
    const at = l.search(/\bcurl (?:-|["'h])/);
    if (at < 0) return false;
    return /"(?:https?:|\$\{(?:SITE_URL|target|keyed|celo|d\.source))[^"]*"/.test(l.slice(at).replace(/'[^']*'/g, "''"));
  });
}

test("curl の見本の URL は、どの公開の文でも単一引用符", () => {
  for (const bad of ['curl -s "https://vet402.com/api/v1/check?url=x"', 'curl -H "Authorization: Bearer k" \\\n  "${SITE_URL}/api/v1/x"', 'x: `curl -s -H "a" \\\\`, \n `curl -s "${target}"`']) assert.equal(looseCurls(bad).length, 1, bad);
  assert.deepEqual(looseCurls(`curl -H "Authorization: Bearer $K" 'https://vet402.com/api/v1/x/'"$ID"'/y'`), []);
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));
  // src/lib/find/snippets.ts は枝 find-ready-calls が直している。統合したらこの除外を外す。
  const files = walk("src").filter((f) => /\.tsx?$/.test(f) && f !== "src/lib/find/snippets.ts");
  const loose = [...files, "README.md", "SKILL.md", "docs/quickstart.md", "public/llms.txt", "public/llms-full-prose.txt"].flatMap((f) => looseCurls(read(f)).map((l) => `${f}: ${l.trim().slice(0, 120)}`));
  assert.deepEqual(loose, []);
});

test("URL を差し込む curl の関数は、URL の中の単一引用符を %27 にする", async () => {
  const { keyedFirstCallDecisionCurl } = await import("@/lib/docs/signup-first-call");
  const { celoExampleDecisionCurl, connectCeloDecisionCurl } = await import("@/lib/docs/celo-example-snippets");
  const url = "https://a.example/x';id;'";
  for (const line of [keyedFirstCallDecisionCurl("K", "https://vet402.com", url), celoExampleDecisionCurl("K", "https://vet402.com", { url, method: "GET" }), connectCeloDecisionCurl({ url, method: "GET" })]) {
    assert.equal((line.match(/'/g) ?? []).length, 2, line);
    assert.doesNotMatch(line, /"https?:/);
  }
});

test("track-record の答えの欄は、短い openapi の schema と本物で同じ", () => {
  type Op200 = { get: { responses: Record<string, { content?: Record<string, { schema: { properties: Json } }> }> } };
  const core = coreOpenApi(servedOpenApi()) as unknown as { paths: Record<string, Op200> };
  const props = core.paths["/api/v1/track-record"]!.get.responses["200"]!.content!["application/json"]!.schema.properties;
  const src = read("src/lib/observatory/track-record.ts");
  const type = /export type TrackRecord = \{([\s\S]*?)\n\};/.exec(src)![1]!;
  const body = /export function trackRecordApiBody[\s\S]*?\.\.\.r,([\s\S]*?)\n {2}\};/.exec(src)![1]!;
  const keys = [...type.matchAll(/^ {2}(\w+):/gm), ...body.matchAll(/^ {4}(\w+):/gm)].map((m) => m[1]!);
  assert.deepEqual(Object.keys(props).sort(), keys.sort());
});
