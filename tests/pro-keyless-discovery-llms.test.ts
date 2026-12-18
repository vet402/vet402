// (a) llms.txt and llms-full.txt name the keyless Pro purchase first.
delete process.env.DATABASE_URL;
delete process.env.POSTGRES_URL;

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { PRO_KEYLESS_PUBLIC_URL, proKeylessOfferSentence, proUsdcOfferSentence } from "@/lib/billing/pro-usdc-copy";
import { PRO_USDC_PATH } from "@/lib/billing/pro-usdc-plan";

function between(text: string, start: string, end: string): string {
  const from = text.indexOf(start);
  const to = text.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `missing ${start} .. ${end}`);
  return text.slice(from, to);
}

test("(a) llms.txt Pro section names the keyless purchase before the keyed one", () => {
  const section = between(readFileSync("public/llms.txt", "utf8"), "## Pro", "## API discovery");
  assert.match(section, /pro\/keyless/);
  assert.ok(section.includes(proKeylessOfferSentence()));
  assert.ok(section.includes(PRO_KEYLESS_PUBLIC_URL));
  assert.ok(section.includes(proUsdcOfferSentence()));
  assert.ok(section.indexOf("pro/keyless") < section.indexOf(PRO_USDC_PATH));
});

test("(a) llms-full.txt Pro section names the keyless purchase before the keyed one", async () => {
  const { GET } = await import("@/app/llms-full.txt/route");
  const body = await (
    await GET(new Request("https://vet402.com/llms-full.txt") as import("next/server").NextRequest)
  ).text();
  const section = between(body, "## Pro", "## Machine endpoints");
  assert.match(section, /pro\/keyless/);
  assert.ok(section.includes(proKeylessOfferSentence()));
  assert.ok(section.includes(PRO_KEYLESS_PUBLIC_URL));
  assert.ok(section.includes(proUsdcOfferSentence()));
  assert.ok(section.indexOf("pro/keyless") < section.indexOf(PRO_USDC_PATH));
});
