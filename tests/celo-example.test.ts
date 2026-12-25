// Celo first-call example when no listing qualifies (no DB).
import "./helpers/css-module-stub";
import { test } from "node:test";
import assert from "node:assert/strict";
import { keyedFirstCallDecisionCurl, keyedFirstCallHostedMcpJson } from "@/lib/docs/signup-first-call";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildKeyIssuanceMail } from "@/lib/onboarding/key-issuance-mail";
import { FirstCallSnippets } from "@/components/dashboard/FirstCallSnippets";
import { pickCeloPublicExample } from "@/lib/docs/celo-example";
import { __setDbForTests } from "@/lib/db/client";

const ROOT = join(__dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

test("pickCeloPublicExample is null without a database", async () => {
  const prev = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  __setDbForTests(null);
  try {
    assert.equal(await pickCeloPublicExample(), null);
  } finally {
    __setDbForTests(null);
    if (prev === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prev;
  }
});

test("issuance mail without a Celo example matches the previous body", () => {
  const siteUrl = "https://vet402.com";
  const expected = [
    "Hi,",
    "",
    "Here is how to make a first keyed call with the API key you just created.",
    "",
    "Paste the full secret you copied on screen wherever this message says YOUR_KEY.",
    "",
    "One line (resolve, then decision):",
    keyedFirstCallDecisionCurl("YOUR_KEY", siteUrl),
    "",
    "MCP client config (Cursor or Claude Desktop, HTTP transport):",
    keyedFirstCallHostedMcpJson("YOUR_KEY", siteUrl),
    "",
    `More examples: ${siteUrl}/docs/api#quickstart`,
    "",
    "If you did not create this key, you can ignore this email.",
    "",
    "vet402",
  ].join("\n");
  const mail = buildKeyIssuanceMail({ siteUrl });
  assert.equal(mail.text, expected);
  assert.doesNotMatch(mail.text, /On Celo:/);
});

test("FirstCallSnippets renders no On Celo block when celoExample is absent", () => {
  const html = renderToStaticMarkup(
    createElement(FirstCallSnippets, { apiKey: "YOUR_KEY", origin: "https://vet402.com" }),
  );
  assert.doesNotMatch(html, /On Celo/);
});

test("/connect hides the Celo decision curl when no example is available at build time", () => {
  const page = read("src/app/connect/page.tsx");
  assert.match(page, /\{celoExample \? \(\s*<MonoCode code=\{connectCeloDecisionCurl\(celoExample\)\} label="curl a Celo seller decision" \/>\s*\) : null\}/);
  assert.doesNotMatch(read("src/lib/connect/celo-guard.ts"), /chainstack\/celo/);
});