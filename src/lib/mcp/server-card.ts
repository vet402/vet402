// ============================================================
// MCP Server Card と AI Catalog（2026-12-05・SEP-2127 MCP Server Cards）。
// 仕様: https://github.com/modelcontextprotocol/experimental-ext-server-card（schema.ts・docs/discovery.md）
//
// 置き場:
//   - カード本体: https://vet402.com/mcp/server-card（<streamable-http-url>/server-card が推奨の場所）
//   - 入口: https://vet402.com/.well-known/ai-catalog.json（ドメイン単位の発見）
//   - 互換: https://vet402.com/.well-known/mcp/server-card.json（古い案の場所を見に来るクローラー向けに同じカード）
//
// 版の一覧は本番の /mcp に initialize と server/discover を送って測ったもの（2026-12-05）。
// 道具（tools）の一覧はカードに書かない（SEP-2127: 一覧は tools/list で取る）。
// ============================================================
import { createHash } from "node:crypto";
import { SITE_URL } from "@/lib/site-url";
import serverJson from "../../../data/listings/mcp/server.json";

export const SERVER_CARD_MEDIA_TYPE = "application/mcp-server-card+json";
export const AI_CATALOG_MEDIA_TYPE = "application/ai-catalog+json";
export const SERVER_CARD_SCHEMA_URL = "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json";

// 名前・版・題・アイコン・リポは MCP Registry の server.json（docs/openapi.yaml から生成・MCP_SERVER_INFO と同じ元）から取る。
// description だけは別: Server Card の上限は 100 字で、server.json の文はそれを越える。
type RegistryServerJson = {
  name: string;
  version: string;
  title: string;
  websiteUrl: string;
  icons: { src: string; mimeType?: string; sizes?: string[] }[];
  repository: { url: string; source: string; directory?: string };
};
const REGISTRY = serverJson as RegistryServerJson;
export const SERVER_CARD_VERSION = REGISTRY.version;

/** 本番の /mcp が受ける MCP の版（新しい順）。 */
export const SUPPORTED_PROTOCOL_VERSIONS = [
  "2026-07-28",
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
] as const;

export const MCP_URL = `${SITE_URL}/mcp`;
export const SERVER_CARD_URL = `${MCP_URL}/server-card`;

/** 100 字以内（schema.ts の maxLength）。 */
export const SERVER_CARD_DESCRIPTION = "Check an x402 seller against vet402's paid purchase records before an agent pays.";

export function serverCard() {
  return {
    $schema: SERVER_CARD_SCHEMA_URL,
    name: REGISTRY.name,
    version: REGISTRY.version,
    title: REGISTRY.title,
    description: SERVER_CARD_DESCRIPTION,
    websiteUrl: REGISTRY.websiteUrl,
    repository: {
      url: REGISTRY.repository.url,
      source: REGISTRY.repository.source,
      ...(REGISTRY.repository.directory ? { subfolder: REGISTRY.repository.directory } : {}),
    },
    icons: REGISTRY.icons,
    remotes: [
      {
        type: "streamable-http",
        url: MCP_URL,
        supportedProtocolVersions: [...SUPPORTED_PROTOCOL_VERSIONS],
      },
    ],
  };
}

export function aiCatalog() {
  return {
    entries: [
      {
        type: SERVER_CARD_MEDIA_TYPE,
        url: SERVER_CARD_URL,
      },
    ],
  };
}

export function jsonBody(value: unknown): { body: string; etag: string } {
  const body = JSON.stringify(value, null, 2) + "\n";
  const etag = `"${createHash("sha256").update(body).digest("base64url").slice(0, 27)}"`;
  return { body, etag };
}

/** discovery.md の CORS と Cache-Control。中身は公開のメタデータだけで読むだけ。 */
export const DISCOVERY_CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, If-None-Match",
  "Access-Control-Expose-Headers": "ETag",
} as const;

export function discoveryResponse(request: Request | undefined, value: unknown, contentType: string): Response {
  const { body, etag } = jsonBody(value);
  const headers = {
    ...DISCOVERY_CORS_HEADERS,
    "Content-Type": contentType,
    "Cache-Control": "public, max-age=3600",
    ETag: etag,
  };
  const inm = request?.headers.get("if-none-match");
  if (inm && inm.split(",").some((t) => t.trim() === etag || t.trim() === "*")) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(body, { status: 200, headers });
}

export function discoveryPreflight(): Response {
  return new Response(null, { status: 204, headers: { ...DISCOVERY_CORS_HEADERS, "Access-Control-Max-Age": "86400" } });
}
