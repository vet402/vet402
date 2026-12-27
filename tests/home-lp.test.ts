// 2026-12-27 lp-new: first-screen promises and layout tied to shipped copy constants.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  HOME_CONNECT_BUTTON,
  HOME_COPY_PROMPT_BUTTON,
  HOME_H1,
  HOME_H1_LINES,
  HOME_LEDE,
} from "@/lib/og/home-copy";
import { isPublicExplorerTxUrl } from "@/lib/observatory/chains";
import { l1PartitionSumsToSettled } from "@/lib/home/evidence-partition";
import { assertHeroColumnAt960 } from "./helpers/assert-home-try-input-sizing";

const HOME_MAIN_SECTION_MAX = 6;

/** Stat card labels on the hero (first screen). */
const HOME_STAT_LABELS = ["real purchases", "APIs delivered", "chains"] as const;

const page = readFileSync("src/app/page.tsx", "utf8");
const css = readFileSync("src/app/home-lp.module.css", "utf8");
const tryJob = readFileSync("src/components/site/home/HomeTryJob.tsx", "utf8");

function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function mainBlock(src: string): string {
  const start = src.indexOf("<main");
  const end = src.indexOf("</main>", start);
  assert.ok(start >= 0 && end > start);
  return src.slice(start, end);
}

test("first-screen copy from constants stays within 45 words (h1, lede, buttons, stat labels)", () => {
  const h1 = `${HOME_H1_LINES[0]} ${HOME_H1_LINES[1]}`;
  assert.equal(HOME_H1, h1);
  const blob = [h1, HOME_LEDE, HOME_CONNECT_BUTTON, HOME_COPY_PROMPT_BUTTON, ...HOME_STAT_LABELS].join(" ");
  const n = wordCount(blob);
  assert.ok(n <= 45, `word count ${n}: ${blob}`);
});

test("main has at most six top-level sections", () => {
  const sections = [...mainBlock(page).matchAll(/<section\b/g)];
  assert.ok(sections.length <= HOME_MAIN_SECTION_MAX, String(sections.length));
});

test("try-job anchors and explorer links match the shipped components", () => {
  assert.match(page, /<HomeTryJob/);
  assert.match(tryJob, /id="lp-check"/);
  assert.match(tryJob, /id="lp-paste-url"/);
  assert.match(page, /isPublicExplorerTxUrl\(receipt\.txUrl\)/);
  assert.ok((page.match(/isPublicExplorerTxUrl\(/g) ?? []).length >= 1);
  const evm = `0x${"ab".repeat(32)}`;
  assert.equal(isPublicExplorerTxUrl(`https://basescan.org/tx/${evm}`), true);
});

test("hero is two columns until 960px, then one column", () => {
  assertHeroColumnAt960();
});

test("breakdown is hidden unless the four L1 buckets sum to settled", () => {
  const asL1 = (over: Record<string, number>) =>
    ({
      settled: 0,
      delivered: 0,
      settledNotDelivered: 0,
      settledResultUnseen: 0,
      inconclusiveSettled: 0,
      ...over,
    }) as Parameters<typeof l1PartitionSumsToSettled>[0];
  assert.equal(
    l1PartitionSumsToSettled(
      asL1({ settled: 10, delivered: 7, settledNotDelivered: 1, settledResultUnseen: 1, inconclusiveSettled: 1 }),
    ),
    true,
  );
  assert.equal(
    l1PartitionSumsToSettled(
      asL1({ settled: 10, delivered: 7, settledNotDelivered: 1, settledResultUnseen: 1, inconclusiveSettled: 0 }),
    ),
    false,
  );
  assert.match(page, /const partitionOk = stats \? l1PartitionSumsToSettled\(stats\.l1\) : false;/);
  assert.match(page, /stats && partitionOk && stats\.l1\.settled > 0/);
  assert.match(page, /notDelivered: stats\.l1\.settledNotDelivered/);
  assert.match(page, /unseen: stats\.l1\.settledResultUnseen/);
  assert.match(page, /requestError: stats\.l1\.inconclusiveSettled/);
});

test("footer and Integrations link /for routes, /memo, /check, and learn pages", () => {
  assert.match(page, /const FOOT_LINKS/);
  assert.match(page, /const LEARN_LINKS/);
  for (const href of ["/for/agent-developers", "/for/wallets", "/for/operators", "/memo", "/check", "/erc-8004"]) {
    assert.match(page, new RegExp(href.replaceAll("/", "\\/")));
  }
});

test("verdict colours use globals lp tokens; other literals are neutral grey", () => {
  const globals = readFileSync("src/app/globals.css", "utf8");
  assert.match(globals, /--lp-allow/);
  assert.match(globals, /--lp-warn/);
  assert.match(globals, /--lp-block/);
  const stripped = css.replace(/var\(--lp-[^)]+\)/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
  const bad: string[] = [];
  for (const m of stripped.matchAll(/#([0-9a-f]{3}|[0-9a-f]{6})\b/gi)) {
    const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
    const [r, g, b] = [0, 2, 4].map((i) => h.slice(i, i + 2).toLowerCase());
    if (!(r === g && g === b)) bad.push(m[0]);
  }
  assert.deepEqual(bad, []);
  assert.match(css, /var\(--lp-allow\)/);
  assert.match(css, /\.tAllow/);
});

test("delivered definition and read timestamp stay in the evidence fold", () => {
  const norm = page.replace(/\s+/g, " ").replace(/&apos;/g, "'");
  assert.match(norm, /Every vet402 purchase goes public, including those that did not deliver\./);
  assert.match(norm, /This share = delivered purchases \/ all paid purchases\. Methodology explains three other shares\. Each leaves out purchases whose result was not seen\./);
  const evidence = page.slice(page.indexOf('id="lp-evidence"'));
  assert.match(page, /delivered: stats\.l1\.delivered,/);
  assert.match(page, /formatPct1\(outcomes\.delivered, ledger\.settled\)/);
  assert.match(evidence, /\{rate\}/);
  assert.match(
    norm,
    /Delivered means a non-empty 2xx other than 202 Accepted, or a 202 Accepted whose result vet402 later fetched and found complete, with more than status words\. A 4xx is inconclusive, because it can come from the shape of/,
  );
  assert.match(page, /<time dateTime=\{readAt\}>/);
});

test("BLOCK sample row hides seller hostname on the home list", () => {
  assert.match(readFileSync("src/components/site/home/HomeSamples.tsx", "utf8"), /Seller \$\{row\.subjectLabel\.slice\(0, 10\)\}…/);
});