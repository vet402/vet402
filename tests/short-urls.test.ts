import { test } from "node:test";
import assert from "node:assert/strict";
import nextConfig from "../next.config";
import { metadata as rootNotFoundMetadata } from "@/app/not-found";
import { metadata as agentNotFoundMetadata } from "@/app/agent/[agentId]/not-found";
import { metadata as payeeNotFoundMetadata } from "@/app/payee/[address]/not-found";
import { metadata as rwaNotFoundMetadata } from "@/app/rwa/[address]/not-found";

const SHORT_REDIRECTS: ReadonlyArray<{ source: string; destination: string }> = [
  { source: "/terms", destination: "/legal/terms" },
  { source: "/privacy", destination: "/legal/privacy" },
  { source: "/legal", destination: "/legal/notice" },
  { source: "/tokushoho", destination: "/legal/notice#commercial-transactions" },
  { source: "/contact", destination: "/legal/notice#contact" },
];

function assertNotFoundMetadata(meta: typeof rootNotFoundMetadata, label: string) {
  assert.deepEqual(
    meta.robots,
    { index: false, follow: true },
    `${label}: robots must be noindex, follow`,
  );
  assert.equal(meta.alternates?.canonical, null, `${label}: canonical must be null`);
}

test("short legal/contact paths redirect with 308 (permanent)", async () => {
  const redirects = await nextConfig.redirects!();
  for (const { source, destination } of SHORT_REDIRECTS) {
    const rule = redirects.find((r) => r.source === source);
    assert.ok(rule, `missing redirect for ${source}`);
    assert.equal(rule.destination, destination, `${source} destination`);
    assert.equal(rule.permanent, true, `${source} must be permanent (308)`);
  }
});

test("not-found boundaries drop layout canonical and stay noindex", () => {
  assertNotFoundMetadata(rootNotFoundMetadata, "root not-found");
  assertNotFoundMetadata(agentNotFoundMetadata, "agent not-found");
  assertNotFoundMetadata(payeeNotFoundMetadata, "payee not-found");
  assertNotFoundMetadata(rwaNotFoundMetadata, "rwa not-found");
});