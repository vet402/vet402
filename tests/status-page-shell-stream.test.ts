// /status cold TTFB: shell HTML must stream before the 30-day table finishes reading.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement, Suspense } from "react";
import { renderToReadableStream } from "react-dom/server";

const DAYS_DELAY_MS = 2_000;
const SHELL_MARKER = "Status row read on the TTFB path";
const DAYS_MARKER = "Daily rows read";

/** Stands in for StatusThirtyDayHistory awaiting getStatusHistoryDaysCached. */
async function delayedThirtyDayHistoryBody() {
  await new Promise((resolve) => setTimeout(resolve, DAYS_DELAY_MS));
  return createElement("p", null, `${DAYS_MARKER} 2026-12-01 00:00 UTC.`);
}

async function readStreamText(stream: ReadableStream<Uint8Array>, started: number): Promise<{ html: string; events: { ms: number; chunk: string }[] }> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let html = "";
  const events: { ms: number; chunk: string }[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = decoder.decode(value, { stream: true });
    html += chunk;
    events.push({ ms: performance.now() - started, chunk });
  }
  return { html, events };
}

function indexWhenAccContains(events: { ms: number; chunk: string }[], needle: string): number | null {
  let acc = "";
  for (const e of events) {
    acc += e.chunk;
    if (acc.includes(needle)) return e.ms;
  }
  return null;
}

async function StatusShellStreamFixture() {
  return createElement(
    "main",
    null,
    createElement("p", null, `${SHELL_MARKER}.`),
    createElement(
      Suspense,
      { fallback: createElement("p", null, "Reading daily samples\u2026") },
      createElement(delayedThirtyDayHistoryBody),
    ),
  );
}

test("/status shell HTML streams before a delayed 30-day history read", { timeout: 15_000 }, async () => {
  // The delay starts with the render, so the clock starts there too. Started at the first read, it came up short on a busy machine.
  const started = performance.now();
  const stream = await renderToReadableStream(createElement(StatusShellStreamFixture));
  const { html, events } = await readStreamText(stream, started);
  const shellMs = indexWhenAccContains(events, SHELL_MARKER);
  const daysMs = indexWhenAccContains(events, DAYS_MARKER);
  assert.notEqual(shellMs, null, "shell marker missing from stream");
  assert.notEqual(daysMs, null, "daily history marker missing from stream");
  assert.ok(shellMs! < daysMs!, `shell at ${shellMs}ms must precede days at ${daysMs}ms`);
  assert.ok(shellMs! < 500, `shell should appear quickly, was ${shellMs}ms`);
  assert.ok(daysMs! >= DAYS_DELAY_MS - 200, `delayed days expected after ~${DAYS_DELAY_MS}ms, was ${daysMs}ms`);
  assert.match(html, /Reading daily samples/);
});