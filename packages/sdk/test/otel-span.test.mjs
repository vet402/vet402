import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { trace, context } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { BasicTracerProvider, SimpleSpanProcessor, InMemorySpanExporter } from "@opentelemetry/sdk-trace-base";

const here = dirname(fileURLToPath(import.meta.url));
const DIST = resolve(here, "../dist");
const { recordVet402SpanAttributes, __vet402OtelTestReset } = await import("../dist/vet402-otel.js");
const { VouchClient } = await import("../dist/index.js");

const exporter = new InMemorySpanExporter();
context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
// sdk-trace-base 2.x: span processors go in the constructor, and register() is gone.
const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
trace.setGlobalTracerProvider(provider);
const tracer = trace.getTracer("vet402-sdk-test");

test("active span receives vet402.* attributes", async () => {
  exporter.reset();
  await tracer.startActiveSpan("judgment", async (span) => {
    await recordVet402SpanAttributes({
      verdict: "WARN",
      host: "seller.example",
      reasonCode: "payee_recommendation_not_allow",
      formulaVersion: "rules-2026-11",
      latencyMs: 42,
    });
    span.end();
  });
  const [finished] = exporter.getFinishedSpans();
  const attrs = finished.attributes;
  assert.equal(attrs["vet402.verdict"], "WARN");
  assert.equal(attrs["vet402.host"], "seller.example");
  assert.equal(attrs["vet402.reason_code"], "payee_recommendation_not_allow");
  assert.equal(attrs["vet402.formula_version"], "rules-2026-11");
  assert.equal(attrs["vet402.latency_ms"], 42);
});

test("getDecision writes only the five vet402.* keys (no URL path, query, key or body)", async () => {
  exporter.reset();
  const body = {
    recommendation: "BLOCK",
    reason_codes: ["payee_recommendation_block", "second"],
    rules_version: "rules-x",
    subject: { canonical_url: "https://seller.example/path?api_key=SECRET123" },
    facts: { signature: "0xdeadbeef" },
  };
  const client = new VouchClient({
    apiKey: "vk_test_SECRET",
    apiUrl: "https://api.invalid/api/v1",
    fetch: async () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }),
  });
  await tracer.startActiveSpan("decision", async (span) => {
    await client.getDecision("a".repeat(64), {});
    span.end();
  });
  const [finished] = exporter.getFinishedSpans();
  const keys = Object.keys(finished.attributes).sort();
  assert.deepEqual(keys, ["vet402.formula_version", "vet402.host", "vet402.latency_ms", "vet402.reason_code", "vet402.verdict"]);
  assert.equal(finished.attributes["vet402.host"], "seller.example");
  assert.equal(finished.attributes["vet402.verdict"], "BLOCK");
  assert.equal(finished.attributes["vet402.reason_code"], "payee_recommendation_block");
  const all = JSON.stringify(finished.attributes);
  for (const leak of ["SECRET", "deadbeef", "/path", "vk_test"]) assert.ok(!all.includes(leak), leak);
});

test("without an active span, recording does not throw", async () => {
  await recordVet402SpanAttributes({ verdict: "ALLOW", host: "x.example", reasonCode: "none", latencyMs: 0 });
});

test("@opentelemetry/api missing: recording is a no-op and does not throw", async () => {
  __vet402OtelTestReset("@vet402/this-package-does-not-exist");
  try {
    await tracer.startActiveSpan("no-otel", async (span) => {
      await recordVet402SpanAttributes({ verdict: "ALLOW", host: "x.example", reasonCode: "none", latencyMs: 1 });
      span.end();
    });
  } finally {
    __vet402OtelTestReset();
  }
});

test("dist has no static node:module import in the OTel helper (browser / edge bundles)", async () => {
  const { readFileSync } = await import("node:fs");
  assert.doesNotMatch(readFileSync(resolve(DIST, "vet402-otel.js"), "utf8"), /from\s+["']node:/);
});
