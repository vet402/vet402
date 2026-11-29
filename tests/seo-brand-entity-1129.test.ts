// 2026-11-29 AI citation check: a search for "vet402" returned only VET 402 course codes.
// The name has to read as this service: one alternateName, sameAs without moved URLs, and the same identities as visible links on /about.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ORG_ALTERNATE_NAME, ORG_SAME_AS, organizationJsonLd } from "@/lib/seo";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

test("Organization carries vet402.com as alternateName and the full sameAs list", () => {
  const org = organizationJsonLd("x");
  assert.equal(ORG_ALTERNATE_NAME, "vet402.com");
  assert.equal(org.alternateName, "vet402.com");
  assert.deepEqual(org.sameAs, [...ORG_SAME_AS]);
});

test("sameAs points at the vet402 org, not the moved personal repo, and names no unpublished package", () => {
  assert.ok(!ORG_SAME_AS.some((u) => u.includes("github.com/kzmttkc/")));
  assert.ok(ORG_SAME_AS.includes("https://github.com/vet402/vet402-observatory-data"));
  // vet402-sdk is not on PyPI (pypi.org/pypi/vet402-sdk/json answered 404 on 2026-11-29).
  assert.ok(!ORG_SAME_AS.some((u) => u.includes("pypi.org")));
  for (const u of ORG_SAME_AS) assert.match(u, /^https:\/\//);
});

test("home WebSite node carries the alternateName", () => {
  const home = read("src/app/page.tsx");
  assert.match(home, /"@type": "WebSite",\s*name: "vet402",\s*alternateName: ORG_ALTERNATE_NAME/);
});

test("/about lists the sameAs identities as visible links and names the domain in its description", () => {
  const about = read("src/app/about/page.tsx");
  assert.match(about, /ORG_SAME_AS\.map/);
  assert.match(about, /About vet402 \(vet402\.com\)/);
  assert.match(about, /vet402 is the service at vet402\.com\./);
});

test("llms.txt does not name a PyPI package that is not published", () => {
  assert.doesNotMatch(read("public/llms.txt"), /PyPI: vet402-sdk/);
});
