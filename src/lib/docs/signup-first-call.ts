import { canonicalUrl } from "@/lib/ids/canonical";

/** Sample payee on post-signup copy and dashboard first-call guides (vitalik.eth). */
export const SIGNUP_FIRST_CALL_PAYEE = "0xd8da6bf26964af9d7eed9e03e53415d37aa96045";

/** Exa search resource id used in signup and API quickstart decision examples. */
export const SIGNUP_FIRST_CALL_RESOURCE_ID =
  "baad6a17bfaf57b11c0c1d8cfb0b38d3d01f09736b7d8af2f92f0313ddef8bdb";

/** Public sample listing URL for the first keyed call (same as docs quickstart). */
export const SIGNUP_FIRST_CALL_SAMPLE_URL = "https://api.exa.ai/search";

export const SIGNUP_FIRST_CALL_SAMPLE_METHOD = "POST";

export function siteApiV1Base(origin: string): string {
  const base = origin.replace(/\/$/, "");
  return base.endsWith("/api/v1") ? base : `${base}/api/v1`;
}

export function siteOriginFromApiBase(apiV1Base: string): string {
  return apiV1Base.replace(/\/api\/v1\/?$/, "");
}

/** Payee URL for first-call copy: caller input or the public sample listing. */
export function normalizeFirstCallPayeeUrl(input?: string | null): string {
  const trimmed = (input ?? "").trim();
  if (!trimmed) return SIGNUP_FIRST_CALL_SAMPLE_URL;
  if (!/^https:\/\//i.test(trimmed)) return SIGNUP_FIRST_CALL_SAMPLE_URL;
  const c = canonicalUrl(trimmed);
  return c?.url ?? trimmed;
}

function listingIdentity(url: string): string | null {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.protocol}//${parsed.hostname.toLowerCase()}${path}`;
  } catch {
    return null;
  }
}

function firstCallMethodQuery(payeeUrl: string): string {
  if (listingIdentity(payeeUrl) === listingIdentity(SIGNUP_FIRST_CALL_SAMPLE_URL)) {
    return `&method=${SIGNUP_FIRST_CALL_SAMPLE_METHOD}`;
  }
  return "";
}

/** Absolute URL for a keyed GET /api/v1/decision (resolve inside the route). */
export function keyedFirstCallDecisionUrl(origin: string, payeeUrl?: string | null): string {
  const url = normalizeFirstCallPayeeUrl(payeeUrl);
  return `${siteApiV1Base(origin)}/decision?url=${encodeURIComponent(url).replace(/'/g, "%27")}${firstCallMethodQuery(url)}`;
}

/** One paste-ready curl: keyed resolve then decision via decision?url=. */
export function keyedFirstCallDecisionCurl(apiKey: string, origin: string, payeeUrl?: string | null): string {
  return `curl -H "Authorization: Bearer ${apiKey}" '${keyedFirstCallDecisionUrl(origin, payeeUrl)}'`;
}

/** Cursor / Claude Desktop: hosted Streamable HTTP MCP with a bearer key on each request. */
export function keyedFirstCallHostedMcpJson(apiKey: string, origin: string): string {
  const site = siteOriginFromApiBase(siteApiV1Base(origin));
  const mcpUrl = `${site.replace(/\/$/, "")}/mcp`;
  return JSON.stringify(
    {
      mcpServers: {
        vet402: {
          type: "http",
          url: mcpUrl,
          headers: {
            Authorization: `Bearer ${apiKey}`,
          },
        },
      },
    },
    null,
    2,
  );
}

/** Max visible secret characters in mail (always leaves at least one character hidden). */
export const API_KEY_MAIL_PREFIX_VISIBLE_MAX = 12;

/** First characters of the secret for email copy (full secret is never mailed). */
export function apiKeyMailPrefix(key: string): string {
  const flat = key.trim();
  if (!flat) return "…";
  const visible = Math.min(API_KEY_MAIL_PREFIX_VISIBLE_MAX, Math.max(0, flat.length - 1));
  if (visible <= 0) return "…";
  return `${flat.slice(0, visible)}…`;
}

/** @deprecated Use keyedFirstCallDecisionCurl for the resolve→decision path. */
export function signupFirstResourceDecisionCurl(apiKey: string, apiV1Base: string): string {
  const origin = siteOriginFromApiBase(apiV1Base);
  return keyedFirstCallDecisionCurl(apiKey, origin);
}

/** Docs quickstart after /signup: paste the issued secret into the env var once. */
export function docsKeyedDecisionCurl(siteUrl: string): string {
  return keyedFirstCallDecisionCurl("$VET402_API_KEY", siteUrl);
}