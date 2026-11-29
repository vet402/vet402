// 2026-11-29 U2: vet402 loads no third-party analytics scripts or CSP hosts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";

const PRIVACY_PAGE = join(process.cwd(), "src/app/legal/privacy/page.tsx");

const BANNED_IN_SRC = [
  "clarity.ms",
  "window.clarity",
  "ClarityTag",
  "ClarityConsent",
  "googletagmanager",
  "google-analytics",
  "bing.com/bat",
] as const;

function walkTsFiles(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walkTsFiles(p, acc);
    else if (/\.(ts|tsx)$/.test(name)) acc.push(p);
  }
  return acc;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

test("src: no third-party analytics wiring (privacy page copy excluded until owner approval)", () => {
  for (const file of walkTsFiles(join(process.cwd(), "src"))) {
    if (file === PRIVACY_PAGE) continue;
    const text = readFileSync(file, "utf8");
    for (const needle of BANNED_IN_SRC) {
      assert.doesNotMatch(text, new RegExp(escapeRe(needle)), `${needle} in ${file}`);
    }
    assert.doesNotMatch(text, /@\/lib\/clarity/, `@/lib/clarity in ${file}`);
  }
  assert.throws(() => readFileSync(join(process.cwd(), "src/lib/clarity.ts")), /ENOENT/);
  for (const rel of ["src/components/site/ClarityTag.tsx", "src/components/site/ClarityConsent.tsx"]) {
    assert.throws(() => readFileSync(join(process.cwd(), rel)), /ENOENT/, rel);
  }
});

async function cspFor(path: string): Promise<string> {
  const { proxy } = await import("@/proxy");
  const res = await proxy(new NextRequest(`http://localhost${path}`));
  return res.headers.get("content-security-policy") ?? "";
}

test("proxy CSP: no third-party script, connect, or image origins", async () => {
  const prev = process.env.NEXT_PUBLIC_CLARITY_PROJECT_ID;
  process.env.NEXT_PUBLIC_CLARITY_PROJECT_ID = "abcdefghijklmnop";
  try {
    for (const path of ["/", "/observatory", "/legal/privacy", "/api/v1/site-events"]) {
      const csp = await cspFor(path);
      assert.doesNotMatch(csp, /clarity|bing\.com|googletagmanager|google-analytics/i, path);
      for (const directive of ["script-src", "connect-src", "img-src"]) {
        const part = csp.split(";").map((s) => s.trim()).find((s) => s.startsWith(directive));
        assert.ok(part, `${directive} missing for ${path}`);
        assert.doesNotMatch(part!, /https?:\/\//, `${directive} has external origin for ${path}`);
      }
    }
  } finally {
    if (prev === undefined) delete process.env.NEXT_PUBLIC_CLARITY_PROJECT_ID;
    else process.env.NEXT_PUBLIC_CLARITY_PROJECT_ID = prev;
  }
});