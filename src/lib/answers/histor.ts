// /blog/histor-mcp-tool-changes の本文。HISTOR の作者が全文を見て公開を了承した文なので、一字も変えない（リンクも本文の中のまま）。
// 了承: https://github.com/alexar76/histor/issues/14#issuecomment-8249358541 。tests/histor-post-0101.test.ts が了承された文と照合する。
import type { AnswerBlock } from "./types";

export const HISTOR_BLOCKS: readonly AnswerBlock[] = [
  { kind: "p", text: "An MCP server can change its tool definitions. HISTOR, built by Aleksandr (alexar76 on GitHub), keeps a signed public log of those changes. Some of Aleksandr's own tools, on modelmarket.dev, also have a paid x402 route. For the routes it has bought from, vet402 has a second kind of record: it paid from its own wallets and noted whether an answer came back." },
  { kind: "p", text: "I run vet402, and I suggested putting the two side by side. Aleksandr built it, and the link went live in December." },
  { kind: "h2", text: "What it looks like" },
  { kind: "p", text: "On December 21, 2026, HISTOR recorded a change to four tools on the server `dev.modelmarket/mcp-security`. For two of them, `histor_check` and `warden_scan`, vet402 has bought from the paid x402 route. Next to the change, HISTOR links to the record for each." },
  { kind: "p", text: "[See the change on HISTOR](https://histor.modelmarket.dev/s/15a674f0502e8fdc#change-1006690)" },
  { kind: "p", text: "The [record for `histor_check`](https://vet402.com/observatory/e/9b20da03-8a1d-4d72-905a-2ae5bd9b54c4) shows three purchases between October 24 and November 6, 2026. All three settled on Base, and all three returned an answer. The [record for `warden_scan`](https://vet402.com/observatory/e/704f9235-b57e-4ece-9cb9-2cab488533b4) shows one purchase, on October 28, with the same result." },
  { kind: "p", text: "Both records read WARN as of December 31, 2026. The reason is age: the last paid test is more than 30 days old. It does not mean a delivery failed." },
  { kind: "h2", text: "How to read the two together" },
  { kind: "p", text: "Each record keeps its own date. These purchases came before the December 21 change, so they say nothing about the tools after it. The change tells you which definitions changed. The delivery record tells you when vet402 last paid that route and got an answer." },
  { kind: "p", text: "HISTOR shows the link only for tools that have a paid route on modelmarket.dev and a purchase record at vet402. Those are Aleksandr's own tools, not every MCP server in the log. The link means that a separate record exists. It sits outside the signed log, and it is not HISTOR's opinion of the seller." },
  { kind: "h2", text: "Checked from the seller's side" },
  { kind: "p", text: "Aleksandr compared eight vet402 purchases across modelmarket.dev routes, made between October 3 and November 6, with the wallet that received them. All eight were there as USDC transfers on Base, each within three seconds of the time vet402 recorded. That confirms the payments and their times. It does not cover what content came back." },
  { kind: "p", text: "The whole exchange is public in [this GitHub thread](https://github.com/alexar76/histor/issues/14)." },
  { kind: "p", text: "To look up an x402 URL before you pay, add it to `https://vet402.com/api/v1/check?url=`. If vet402 has never bought from that URL, the answer says so." },
];
