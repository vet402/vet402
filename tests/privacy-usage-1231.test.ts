// env -u DATABASE_URL npx tsx --test --test-concurrency=2 --test-force-exit tests/privacy-usage-1231.test.ts
// 2026-12-31 オーナー承認（EVENING_FINAL.md §7）の英文が privacy 頁に一字一句あることを固定する。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LEGAL_PRIVACY_DISPLAY, LEGAL_PRIVACY_REVISION_DAY } from "@/lib/legal/document-dates";

const PAGE = readFileSync("src/app/legal/privacy/page.tsx", "utf8");

/** JSX 頁の見え方に近いプレーンテキスト（空白だけ正規化）。 */
function plain(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/^\s*\/\/.*$/gm, " ")
    .replace(/\{" "\}/g, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&apos;/g, "'")
    .replace(/\{FUNNEL_EVENT_RETENTION_DAYS\.toString\(\)\}/g, "35")
    .replace(/\{DECISION_LOG_ENTRY_RETENTION_DAYS\.toString\(\)\}/g, "180")
    .replace(/\{LOOKUP_CALLER_RETENTION_DAYS\.toString\(\)\}/g, "")
    .replace(/\{[^}]+\}/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const PAGE_PLAIN = plain(PAGE);

/** 承認文（空白の違いを除いて一致させる）。 */
const APPROVED: readonly string[] = [
  "When a client connects to https://vet402.com/mcp or https://vet402.com/mcp/pay with a protocol version that has sessions, vet402 answers with a random Mcp-Session-Id. Crawlers and vet402's own checks get none. The id is used only for counting. For requests with a session id, vet402 also stores one row when the connection opens, when the tool list is read, when a tool answers, and when either of those two requests fails. Each row holds the UTC day, the time, a caller_hash made from the session id, and a fixed label. The label names the step and, depending on the step, the tool, a client name from a fixed list, whether an API key was sent, or a failure reason from a fixed list. The tool input is not stored. These rows are deleted on the same 35-day schedule.",
  "vet402's servers also add these counts per UTC day to site_events_daily. (1) MCP steps outside a session, and MCP requests stopped by the per-minute limit: the step, tool name and failure reason. (2) 400 and 404 answers of the check, presign, find and decision APIs, and of a seller URL put after https://vet402.com/: the API route, status and reason. (3) The first of the check, decision and MCP entries that answered a key-less caller in a UTC week, and whether that caller was marked as active the previous week. (4) Answers at https://vet402.com/find/ followed by search words. Each count also holds a client name from a fixed list and, except for (3), whether an API key was sent. vet402 picks that name from the User-Agent header and, for MCP, from the name the client sends. The reasons are fixed words written by vet402. The URL, the search words, the IP address, the User-Agent text and any identifier are not stored with these counts. They are kept without an expiry date.",
  "Only five counts remain in the weekly table:",
  "The daily count of first entries described under Site usage counts also remains. It holds no hash, IP address or User-Agent.",
  "The browser reports these page counts to vet402.com itself. For these page counts, vet402 reads the User-Agent and origin headers only to skip bots and requests from other sites",
  "The interest is counting whether key-less use is recurring and which entry it starts with. vet402 limits this to weekly pseudonymized digests, bloom positions and daily counts, and does not store the raw IP address or User-Agent.",
  "The five aggregate counts for each closed week and the daily count of first entries remain without an expiry date.",
  "MCP tool funnel event rows in funnel_events, including the rows for connection steps, are deleted once they are older than 35 UTC days.",
  "After vet402 closes the week, only the five aggregate counts for that week remain in the weekly table. They hold no hash and cannot be linked to a particular caller. The daily count of first entries also remains, with no hash, IP address or User-Agent.",
  "The hash of a payment that someone asks vet402 to check can also be sent to it, as described under Chain RPC services for payment proofs.",
  "When someone asks vet402 to check a payment (/api/v1/payment-proof, the after-payment check, the check_payment_proof MCP tool, a purchase receipt or a SafePay report sent to vet402, or a check of an ERC-8004 feedback that names a payment), vet402's servers send the transaction hash in that request or feedback to the RPC service vet402 uses for that network: the providers listed above for Base, Arbitrum One, Avalanche C-Chain, Solana and Stellar, the BNB Chain public dataseed (bsc-dataseed.bnbchain.org) for BNB Chain, and the RPC set in vet402's configuration for Celo, Arc, Tempo and XRPL.",
];

test("privacy revision date is 2026-12-31 on this branch", () => {
  assert.equal(LEGAL_PRIVACY_REVISION_DAY, "2026-12-31");
  assert.equal(LEGAL_PRIVACY_DISPLAY, "December 31, 2026");
});

test("approved privacy usage text is on the page (whitespace-normalized)", () => {
  for (const sentence of APPROVED) {
    assert.ok(PAGE_PLAIN.includes(sentence), `missing approved fragment: ${sentence.slice(0, 80)}…`);
  }
});

test("decision_log_entries block was not duplicated (base branch already had item 1)", () => {
  const label = "Consented decision entries";
  assert.equal((PAGE.match(new RegExp(label, "g")) ?? []).length, 1);
  assert.match(PAGE_PLAIN, /Without that agreement no entry is written/);
});