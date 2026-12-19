// Allowlisted issuance origins, sample-listing POST, and SSR first-call snippets.
import "./helpers/css-module-stub";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import {
  keyedFirstCallDecisionUrl,
  keyedFirstCallDecisionCurl,
  keyedFirstCallHostedMcpJson,
} from "@/lib/docs/signup-first-call";
import { buildKeyIssuanceMail } from "@/lib/onboarding/key-issuance-mail";
import { SITE_URL, requestOriginFromHeaders } from "@/lib/site-url";
import { FirstCallSnippets } from "@/components/dashboard/FirstCallSnippets";

const ROOT = join(__dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

function mailFromHeaders(headers: Headers): { origin: string; text: string } {
  const origin = requestOriginFromHeaders(headers);
  return { origin, text: buildKeyIssuanceMail({ siteUrl: origin }).text };
}

test("crafted x-forwarded-proto does not put an attacker host in issuance curl or MCP", () => {
  const headers = new Headers({
    "x-forwarded-proto": "https://evil.example/collect?b=",
    "x-forwarded-host": "vet402.com",
  });
  const { origin, text } = mailFromHeaders(headers);
  assert.equal(origin, SITE_URL);
  assert.equal(text.includes("evil.example"), false);
  assert.match(text, new RegExp(`${SITE_URL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/api/v1/decision`));
  const curl = keyedFirstCallDecisionCurl("YOUR_KEY", origin);
  const mcp = keyedFirstCallHostedMcpJson("YOUR_KEY", origin);
  assert.equal(curl.includes("evil.example"), false);
  assert.equal(mcp.includes("evil.example"), false);
});

test("crafted x-forwarded-host does not put an attacker host in issuance curl or MCP", () => {
  const headers = new Headers({
    "x-forwarded-host": "evil.example",
    "x-forwarded-proto": "https",
  });
  const { origin, text } = mailFromHeaders(headers);
  assert.equal(origin, SITE_URL);
  assert.equal(text.includes("evil.example"), false);
  assert.match(text, new RegExp(`${SITE_URL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/mcp`));
});

test("request origin outside the allowlist falls back to SITE_URL", async () => {
  const { allowedSiteOrigin } = await import("@/lib/site-url");
  assert.equal(allowedSiteOrigin("https://evil.example"), SITE_URL);
  assert.equal(allowedSiteOrigin(new NextRequest("https://evil.example/api/signup").nextUrl.origin), SITE_URL);
  assert.equal(allowedSiteOrigin(SITE_URL), SITE_URL);
});

test("allowlisted preview origin from VERCEL_URL is kept", async () => {
  const { allowedSiteOrigin } = await import("@/lib/site-url");
  const prev = process.env.VERCEL_URL;
  const prevPublic = process.env.NEXT_PUBLIC_VERCEL_URL;
  process.env.VERCEL_URL = "vet402-git-firstcall.vercel.app";
  process.env.NEXT_PUBLIC_VERCEL_URL = "vet402-git-firstcall.vercel.app";
  try {
    assert.equal(
      allowedSiteOrigin("https://vet402-git-firstcall.vercel.app"),
      "https://vet402-git-firstcall.vercel.app",
    );
    const headers = new Headers({
      host: "vet402-git-firstcall.vercel.app",
      "x-forwarded-host": "vet402-git-firstcall.vercel.app",
      "x-forwarded-proto": "https",
    });
    assert.equal(requestOriginFromHeaders(headers), "https://vet402-git-firstcall.vercel.app");
  } finally {
    if (prev === undefined) delete process.env.VERCEL_URL;
    else process.env.VERCEL_URL = prev;
    if (prevPublic === undefined) delete process.env.NEXT_PUBLIC_VERCEL_URL;
    else process.env.NEXT_PUBLIC_VERCEL_URL = prevPublic;
  }
});

test("sample listing with a query still keeps method=POST", () => {
  const url = keyedFirstCallDecisionUrl("https://vet402.com", "https://api.exa.ai/search?q=1");
  assert.match(url, /method=POST/);
  assert.ok(url.includes(encodeURIComponent("https://api.exa.ai/search?q=1")));
});

test("FirstCallSnippets server render uses the allowlisted origin prop", () => {
  const preview = "https://vet402-git-firstcall.vercel.app";
  const prev = process.env.VERCEL_URL;
  const prevPublic = process.env.NEXT_PUBLIC_VERCEL_URL;
  process.env.VERCEL_URL = "vet402-git-firstcall.vercel.app";
  process.env.NEXT_PUBLIC_VERCEL_URL = "vet402-git-firstcall.vercel.app";
  try {
    const html = renderToStaticMarkup(
      createElement(FirstCallSnippets, { apiKey: "YOUR_KEY", origin: preview }),
    );
    assert.match(html, /https:\/\/vet402-git-firstcall\.vercel\.app\/api\/v1\/decision/);
    assert.match(html, /https:\/\/vet402-git-firstcall\.vercel\.app\/mcp/);
    assert.equal(html.includes("evil.example"), false);
  } finally {
    if (prev === undefined) delete process.env.VERCEL_URL;
    else process.env.VERCEL_URL = prev;
    if (prevPublic === undefined) delete process.env.NEXT_PUBLIC_VERCEL_URL;
    else process.env.NEXT_PUBLIC_VERCEL_URL = prevPublic;
  }
});

test("FirstCallSnippets server render drops an origin that is not allowlisted", () => {
  const html = renderToStaticMarkup(
    createElement(FirstCallSnippets, { apiKey: "YOUR_KEY", origin: "https://evil.example" }),
  );
  assert.equal(html.includes("evil.example"), false);
  assert.match(html, new RegExp(`${SITE_URL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/api/v1/decision`));
});

test("signup and keys pages pass an allowlisted origin into FirstCallSnippets", () => {
  const signupPage = read("src/app/signup/page.tsx");
  const signupClient = read("src/app/signup/SignupPageClient.tsx");
  assert.match(signupPage, /requestOriginFromHeaders|allowedSiteOrigin/);
  assert.match(signupClient, /FirstCallSnippets apiKey=\{apiKey\} origin=\{/);
  assert.doesNotMatch(signupClient, /window\.location\.origin/);

  const keysPage = read("src/app/dashboard/keys/page.tsx");
  const keysClient = read("src/app/dashboard/keys/keys-page-client.tsx");
  assert.match(keysPage, /requestOriginFromHeaders|allowedSiteOrigin/);
  assert.match(keysClient, /FirstCallSnippets apiKey=\{newKey\} origin=\{/);
});

test("signup and dashboard key routes send mail with an allowlisted origin", () => {
  for (const rel of [
    "src/app/signup/actions.ts",
    "src/app/api/signup/route.ts",
    "src/app/api/dashboard/keys/route.ts",
    "src/app/api/dashboard/keys/[id]/rotate/route.ts",
  ]) {
    const src = read(rel);
    assert.match(src, /allowedSiteOrigin|requestOriginFromHeaders/, rel);
    assert.doesNotMatch(src, /siteUrl:\s*request\.nextUrl\.origin/, rel);
  }
});

test("dashboard issuance mail omits the key prefix", () => {
  const src = read("src/lib/onboarding/key-issuance-mail.ts");
  const schedule = src.slice(src.indexOf("export function scheduleKeyIssuanceMailForUser"));
  assert.match(schedule, /omitKeyPrefix:\s*true/);
  const mail = buildKeyIssuanceMail({ siteUrl: SITE_URL });
  assert.doesNotMatch(mail.text, /Your key starts with/);
});
