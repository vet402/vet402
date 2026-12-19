// Post-signup first keyed call: shared curl/MCP builders and a live decision hit via the route.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import {
  SIGNUP_FIRST_CALL_SAMPLE_URL,
  apiKeyMailPrefix,
  keyedFirstCallDecisionCurl,
  keyedFirstCallDecisionUrl,
  keyedFirstCallHostedMcpJson,
} from "@/lib/docs/signup-first-call";
import { buildKeyIssuanceMail } from "@/lib/onboarding/key-issuance-mail";
import { firstCallCurl } from "@/lib/onboarding/dormant-key-mail";
import { __setCheckSellerCacheForTests } from "@/lib/api/check-seller-cache";
import { __setDbForTests } from "@/lib/db/client";
import { setMcpDepsForTest } from "@/lib/mcp/deps";
import { keylessVerdictDeps } from "./helpers/keyless-verdict-deps";

const ROOT = join(__dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const DEV_KEY = "dev_local_first_call_key";

function assertPublicEnglish(text: string, label: string) {
  assert.doesNotMatch(text, /\b(we|our|us)\b/i, label);
  assert.doesNotMatch(text, /—/, label);
  assert.doesNotMatch(text, /;/, label);
}

test("keyedFirstCallDecisionCurl is one line and matches dormant-key firstCallCurl with YOUR_KEY", () => {
  const curl = keyedFirstCallDecisionCurl("vouch_live_abc", "https://vet402.com");
  assert.ok(!curl.includes("\n"), "single line");
  assert.match(curl, /\/api\/v1\/decision\?url=/);
  assert.match(curl, /method=POST/);
  assert.equal(firstCallCurl("https://vet402.com"), keyedFirstCallDecisionCurl("YOUR_KEY", "https://vet402.com"));
});

test("keyedFirstCallHostedMcpJson names http transport and Authorization", () => {
  const json = keyedFirstCallHostedMcpJson("vouch_live_x", "https://vet402.com");
  const parsed = JSON.parse(json) as {
    mcpServers: { vet402: { type: string; url: string; headers: Record<string, string> } };
  };
  assert.equal(parsed.mcpServers.vet402.type, "http");
  assert.equal(parsed.mcpServers.vet402.url, "https://vet402.com/mcp");
  assert.equal(parsed.mcpServers.vet402.headers.Authorization, "Bearer vouch_live_x");
  assertPublicEnglish(json, "mcp json");
});

test("apiKeyMailPrefix never mails a short dev key in full", () => {
  const short = "vouch_test_key_abc";
  const prefix = apiKeyMailPrefix(short);
  assert.ok(!prefix.includes(short));
  const mail = buildKeyIssuanceMail({ keyPrefix: prefix, siteUrl: "https://vet402.com" });
  assert.doesNotMatch(mail.text, new RegExp(short));
});

test("keyedFirstCallDecisionUrl keeps method=POST for the exa sample spellings", () => {
  const origin = "https://vet402.com";
  const canonical = encodeURIComponent("https://api.exa.ai/search");
  for (const payee of ["", "https://api.exa.ai/search/", "https://API.exa.ai/search"]) {
    const url = keyedFirstCallDecisionUrl(origin, payee || null);
    assert.match(url, /method=POST/, payee || "(default sample)");
    assert.ok(url.includes(canonical), payee || "(default sample)");
  }
});

test("signup issuance mail omits any key prefix hint", () => {
  const prev = process.env.VERCEL_URL;
  process.env.VERCEL_URL = "preview.example";
  try {
    const mail = buildKeyIssuanceMail({ siteUrl: "https://preview.example" });
    assert.doesNotMatch(mail.text, /Your key starts with/);
    assert.match(mail.text, /Paste the full secret you copied on screen/);
    assert.match(mail.text, /https:\/\/preview\.example\/api\/v1\/decision/);
  } finally {
    if (prev === undefined) delete process.env.VERCEL_URL;
    else process.env.VERCEL_URL = prev;
  }
});

test("dashboard key routes schedule issuance mail after the JSON body", () => {
  for (const rel of ["src/app/api/dashboard/keys/route.ts", "src/app/api/dashboard/keys/[id]/rotate/route.ts"]) {
    const src = read(rel);
    assert.match(src, /scheduleKeyIssuanceMailForUser/);
    assert.doesNotMatch(src, /await getAccountById/);
    const mailAt = src.lastIndexOf("scheduleKeyIssuanceMailForUser");
    const jsonAt = src.lastIndexOf("NextResponse.json", mailAt);
    assert.ok(jsonAt >= 0 && mailAt > jsonAt, rel);
  }
});

test("issuance mail leaves out the full secret and includes prefix plus YOUR_KEY placeholders", () => {
  const full = `vouch_live_${"a".repeat(48)}`;
  const mail = buildKeyIssuanceMail({ keyPrefix: apiKeyMailPrefix(full), siteUrl: "https://vet402.com" });
  assert.doesNotMatch(mail.text, new RegExp(full));
  assert.match(mail.text, new RegExp(`Your key starts with ${apiKeyMailPrefix(full).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  assert.match(mail.text, /YOUR_KEY/);
  const curls = mail.text.split("\n").filter((l) => l.startsWith("curl "));
  assert.equal(curls.length, 1);
  assert.equal(curls[0], keyedFirstCallDecisionCurl("YOUR_KEY", "https://vet402.com"));
  assertPublicEnglish(mail.text, "issuance mail");
});

test("signup and dashboard keys success surfaces use FirstCallSnippets", () => {
  const signup = read("src/app/signup/SignupPageClient.tsx");
  assert.match(signup, /FirstCallSnippets/);
  assert.match(signup, /Make a first keyed call/);
  const keys = read("src/app/dashboard/keys/keys-page-client.tsx");
  assert.match(keys, /FirstCallSnippets apiKey=\{newKey\}/);
});

test("the built curl URL returns 200 from GET /api/v1/decision with DEV_API_KEY", async () => {
  process.env.DEV_API_KEY = DEV_KEY;
  process.env.APP_ENV = "development";
  const prevDb = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  __setDbForTests(null);

  const curl = keyedFirstCallDecisionCurl(DEV_KEY, "http://localhost:3000");
  const target = keyedFirstCallDecisionUrl("http://localhost:3000");
  assert.equal(curl, `curl -H "Authorization: Bearer ${DEV_KEY}" "${target}"`);
  assert.ok(target.includes(encodeURIComponent(SIGNUP_FIRST_CALL_SAMPLE_URL)));

  const sample = SIGNUP_FIRST_CALL_SAMPLE_URL;
  setMcpDepsForTest(
    Object.assign(keylessVerdictDeps(), {
      resolve: async (q: string) =>
        q.startsWith(sample)
          ? {
              resource: {
                observatory_id: "00000000-0000-0000-0000-00000000f1ca",
                canonical_url: sample,
                method: "POST",
              },
              endpoints: [],
            }
          : { resource: null, endpoints: [] },
    }) as never,
  );
  __setCheckSellerCacheForTests(((cb: () => Promise<unknown>) => async () => cb()) as never);

  try {
    const { GET } = await import("@/app/api/v1/decision/route");
    const res = await GET(
      new NextRequest(target, {
        headers: {
          Authorization: `Bearer ${DEV_KEY}`,
          "x-real-ip": "203.0.113.55",
        },
      }),
    );
    const text = await res.text();
    assert.equal(res.status, 200, text);
    const body = JSON.parse(text) as { recommendation?: string };
    assert.equal(body.recommendation, "ALLOW");
  } finally {
    setMcpDepsForTest(null);
    __setCheckSellerCacheForTests(null);
    __setDbForTests(null);
    if (prevDb === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDb;
  }
});