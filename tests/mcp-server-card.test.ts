// MCP Server Card と AI Catalog（2026-12-05・SEP-2127）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { GET as getCard, OPTIONS as optionsCard, POST as postCard } from "@/app/api/mcp/server-card/route";
import { GET as getLegacyCard } from "@/app/.well-known/mcp/server-card.json/route";
import { GET as getCatalog } from "@/app/.well-known/ai-catalog.json/route";
import { MCP_SERVER_INFO } from "@/lib/mcp/server-info";
import { SERVER_CARD_URL, SERVER_CARD_VERSION, serverCard } from "@/lib/mcp/server-card";

const req = (url: string, headers: Record<string, string> = {}) => new NextRequest(url, { headers });

test("カードは schema.ts の必須欄と字数の上限を満たし、/mcp の版と名前が合う", async () => {
  const res = getCard(req("https://vet402.com/api/mcp/server-card"));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/mcp-server-card+json");
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.match(res.headers.get("cache-control") ?? "", /public, max-age=3600/);
  const card = await res.json();
  assert.equal(card.$schema, "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json");
  assert.match(card.name, /^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/);
  assert.ok(card.description.length >= 1 && card.description.length <= 100);
  assert.ok(card.title.length <= 100);
  assert.equal(card.version, MCP_SERVER_INFO.version);
  const registry = JSON.parse(readFileSync(join(process.cwd(), "data/listings/mcp/server.json"), "utf8"));
  assert.equal(card.name, registry.name);
  assert.deepEqual(card.repository, registry.repository);
  assert.equal(card.repository.subfolder, "packages/mcp-server");
  assert.equal(card.remotes[0].url, registry.remotes[0].url);
  assert.equal(SERVER_CARD_VERSION, MCP_SERVER_INFO.version);
  assert.equal(card.remotes[0].type, "streamable-http");
  assert.equal(card.remotes[0].url, "https://vet402.com/mcp");
  assert.ok(card.remotes[0].supportedProtocolVersions.includes("2025-06-18"));
  assert.ok(card.remotes[0].supportedProtocolVersions.includes("2026-07-28"));
  assert.equal("tools" in card, false);
});

test("ETag が合えば 304、OPTIONS は 204、POST は 405", async () => {
  const first = getCard(req("https://vet402.com/api/mcp/server-card"));
  const etag = first.headers.get("etag");
  assert.ok(etag);
  const again = getCard(req("https://vet402.com/api/mcp/server-card", { "if-none-match": etag! }));
  assert.equal(again.status, 304);
  assert.equal(optionsCard().status, 204);
  assert.equal(postCard!().status, 405);
});

test("互換の /.well-known/mcp/server-card.json は同じカード", async () => {
  const legacy = await getLegacyCard(req("https://vet402.com/.well-known/mcp/server-card.json")).json();
  assert.deepEqual(legacy, serverCard());
});

test("AI Catalog はカードの URL を指し、rewrite がある", async () => {
  const res = getCatalog(req("https://vet402.com/.well-known/ai-catalog.json"));
  assert.equal(res.headers.get("content-type"), "application/ai-catalog+json");
  const cat = await res.json();
  assert.deepEqual(cat.entries, [{ type: "application/mcp-server-card+json", url: SERVER_CARD_URL }]);
  assert.equal(SERVER_CARD_URL, "https://vet402.com/mcp/server-card");
  const cfg = readFileSync(join(process.cwd(), "next.config.ts"), "utf8");
  assert.match(cfg, /source: "\/mcp\/server-card", destination: "\/api\/mcp\/server-card"/);
});
