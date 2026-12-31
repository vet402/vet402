// ============================================================
// 失敗の辞典の .md 版（/errors.md と /errors/<slug>.md）。文は catalog.ts と shared-text.ts から出す。
// 入口: renderX402ErrorsMarkdown、renderX402ErrorMarkdown。
// ============================================================
import { SITE_URL } from "@/lib/site-url";
import { X402_ERRORS, X402_ERRORS_TITLE, x402ErrorPath, type X402Error } from "./catalog";
import { AFTER_PAY_CHECK, AUTHORIZATION_CHECK } from "./commands";
import { x402ErrorCountSentence } from "./count-sentence";
import type { X402ErrorCounts } from "./counts";
import { INDEX_COLUMN_LABELS, INDEX_COLUMNS, SERVER_ERROR, TIMED_OUT } from "./index-columns";
import { INDEX_TEXT, MONEY_CHECK } from "./shared-text";
import { STILL_402, STILL_402_PATH } from "./still-402";

const code = (s: string, lang = "sh") => ["```" + lang, s, "```"].join("\n");
const bullets = (items: readonly string[]) => items.map((i) => `- ${i}`).join("\n");
const numbered = (items: readonly string[]) => items.map((s, i) => `${i + 1}. ${s}`).join("\n");

export function renderX402ErrorsMarkdown(): string {
  const unnamed = [TIMED_OUT, SERVER_ERROR].map(
    (r) => `| [${r.text}](${SITE_URL}${r.path}.md) (also: ${r.alsoSeenAs.map((a) => `\`${a}\``).join(", ")}) | ${r.short} | ${r.money} | ${r.next} | ${r.raisedBy} |`,
  );
  const rows = X402_ERRORS.map((e) => {
    const also = e.alsoSeenAs.length ? ` (also: ${e.alsoSeenAs.map((a) => `\`${a}\``).join(", ")})` : "";
    return `| [\`${e.text}\`](${SITE_URL}${x402ErrorPath(e.slug)}.md)${also} | ${e.short} | ${INDEX_COLUMNS[e.slug]!.money} | ${INDEX_COLUMNS[e.slug]!.next} | ${e.raisedBy} |`;
  });
  return [
    `# ${X402_ERRORS_TITLE}`,
    INDEX_TEXT.lead,
    `You paid, and the seller answers 402 again? [${STILL_402.title}](${SITE_URL}${STILL_402_PATH}.md)`,
    [`| Error text | What it means | ${INDEX_COLUMN_LABELS.money} | ${INDEX_COLUMN_LABELS.next} | Raised by |`, "| --- | --- | --- | --- | --- |", ...unnamed, ...rows].join("\n"),
    INDEX_TEXT.sources,
    `HTML: ${SITE_URL}/errors`,
  ].join("\n\n");
}

export function renderX402ErrorMarkdown(e: X402Error, counts: X402ErrorCounts | null): string {
  const parts: string[] = [`# ${e.text}`, e.lead];
  if (e.alsoSeenAs.length) parts.push(`Also seen as: ${e.alsoSeenAs.map((a) => `\`${a}\``).join(", ")}`);
  parts.push(`Raised by: ${e.raisedBy}.`);
  parts.push("## What to do next");
  if (e.signNow) parts.push(e.signNow);
  parts.push(numbered(e.next), bullets(e.avoid));
  if (e.command) parts.push(`### ${e.command.title}`, e.command.before, code(e.command.code, e.command.lang), e.command.note);
  if (e.command?.body) parts.push(e.command.body.before, code(e.command.body.code));
  parts.push(
    `## ${MONEY_CHECK.heading}`,
    `${e.moneyNote} ${MONEY_CHECK.intro}`,
    MONEY_CHECK.paste,
    `### ${MONEY_CHECK.authorization.title}`,
    MONEY_CHECK.authorization.before,
    code(AUTHORIZATION_CHECK),
    MONEY_CHECK.authorization.after,
    `### ${MONEY_CHECK.solana.title}`,
    numbered(MONEY_CHECK.solana.steps),
    `Where the SDK keeps the memo and blockhash: ${MONEY_CHECK.solanaUrl}`,
    `### ${MONEY_CHECK.transaction.title}`,
    MONEY_CHECK.transaction.before,
    code(AFTER_PAY_CHECK),
    `${MONEY_CHECK.transaction.after} Fields: ${SITE_URL}/docs/after-payment`,
    "## Why it happens",
    bullets(e.causes),
  );
  if (e.sellerFix.length) parts.push("## If you run the seller", bullets(e.sellerFix));
  parts.push(
    "## In vet402's own purchases",
    x402ErrorCountSentence(e, counts),
    "## Sources",
    bullets(e.source.map((s) => `[${s.label}](${s.url})`)),
    `HTML: ${SITE_URL}${x402ErrorPath(e.slug)}`,
    `${STILL_402.title}: ${SITE_URL}${STILL_402_PATH}.md`,
    `Other errors: ${SITE_URL}/errors.md`,
  );
  return parts.join("\n\n");
}
