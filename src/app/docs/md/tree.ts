// ============================================================
// 頁の React の木を Markdown に直す（2026-12-28）。/docs/<頁>.md はこれで HTML の頁と同じ部品から作る（手書きの写しは無い）。
// サーバーの部品は呼んで開く。ブラウザの部品（"use client"）はサーバーでは参照なので開けない。docs の頁が使う物だけを名指しで読む。
// 知らないブラウザの部品に当たったら投げる: 黙って文を落とすより、試験（全頁を回す）で気づく方がよい。
// ここに置く理由: 頁の部品（"use client" を含む）を名指しするので、共有の src/lib には置けない。呼ばずに、型が同じかだけを見る。
// 入口: treeToMarkdown。
// ============================================================
import { Fragment, isValidElement, type ReactElement, type ReactNode } from "react";
import Link from "next/link";
import CodeBlock from "@/components/docs/CodeBlock";
import DocsToc from "@/components/docs/DocsToc";
import InstallTabs from "@/components/docs/InstallTabs";
import { PromptCopyButton } from "@/components/docs/PromptCopyButton";
import { TableScroll } from "@/components/site/TableScroll";
import { PublicRecordsFailedPage } from "@/components/site/PublicRecordsFailedPage";
import TrackView from "@/components/site/TrackView";
import type { InstallTab } from "@/lib/docs/mcp-install-tabs";
import { SITE_URL } from "@/lib/site-url";

/** 頁が「記録を読めない」画面を返した時。答えは 503 にして、失敗の画面をキャッシュさせない。 */
export class RecordsUnavailable extends Error {}

type Props = Record<string, unknown> & { children?: ReactNode };

const DROP = new Set<unknown>([DocsToc, TrackView, PromptCopyButton, "script", "style", "svg", "button", "nav", "input", "img"]);
/** 紙面の飾り: 頁の頭の欄・節の番号・画面に出ない文。 */
const DECORATION = /(?:^|\s)(?:page-meta|sec-no|sr-only)(?:\s|$)/;
const BLOCK = new Set(["p", "div", "section", "article", "main", "header", "footer", "aside", "figure", "figcaption", "details", "summary", "dl", "dt", "dd", "blockquote"]);
const HEADING: Record<string, string> = { h1: "#", h2: "##", h3: "###", h4: "####", h5: "#####" };

const absolute = (href: string) => (href.startsWith("/") ? `${SITE_URL}${href}` : href);
const fence = (code: string) => `\n\n\`\`\`\n${code.trim()}\n\`\`\`\n\n`;
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
/** 囲み（コード）の中の空白は変えない。 */
function tidy(md: string): string {
  return md
    .split(/(\n```\n[\s\S]*?\n```\n)/)
    .map((part, i) => (i % 2 ? part : part.replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n")))
    .join("")
    .replace(/\n{3,}```/g, "\n\n```")
    .replace(/```\n{3,}/g, "```\n\n")
    .trim();
}

function link(href: unknown, text: string): string {
  const label = oneLine(text);
  if (typeof href !== "string" || href.startsWith("#")) return label;
  const to = absolute(href);
  return label === to ? to : `[${label}](${to})`;
}

async function list(children: ReactNode, ordered: boolean): Promise<string> {
  const items = (await Promise.all(flat(children).map(async (c) => tidy(await walk(c))))).filter(Boolean);
  return `\n\n${items.map((t, i) => `${ordered ? `${i + 1}.` : "-"} ${t.replace(/\n/g, "\n  ")}`).join("\n")}\n\n`;
}

function flat(node: ReactNode): ReactNode[] {
  if (Array.isArray(node)) return node.flatMap(flat);
  if (isValidElement(node) && node.type === Fragment) return flat((node.props as Props).children);
  return node === null || node === undefined || typeof node === "boolean" ? [] : [node];
}

/** 表は 1 行ずつ `| a | b |`。見出しの行の後に区切りを入れる。 */
async function table(node: ReactNode): Promise<string> {
  const rows: { head: boolean; cells: string[] }[] = [];
  const visit = async (n: ReactNode, head: boolean): Promise<void> => {
    for (const c of flat(await open(n))) {
      if (!isValidElement(c)) continue;
      const el = c as ReactElement<Props>;
      if (el.type === "tr") {
        const cells = await Promise.all(flat(el.props.children).map(async (x) => oneLine(await walk(x)).replace(/\|/g, "\\|")));
        rows.push({ head, cells });
      } else await visit(el.type === "caption" ? null : typeof el.type === "string" ? el.props.children : el, head || el.type === "thead");
    }
  };
  await visit(node, false);
  if (rows.length === 0) return "";
  const lines = rows.map((r) => `| ${r.cells.join(" | ")} |`);
  const at = rows.findIndex((r) => r.head) + 1;
  lines.splice(at === 0 ? 1 : at, 0, `|${" --- |".repeat(rows[0]!.cells.length)}`);
  return `\n\n${lines.join("\n")}\n\n`;
}

function isClientReference(type: unknown): boolean {
  return (type as { $$typeof?: symbol } | null)?.$$typeof === Symbol.for("react.client.reference");
}

/** サーバーの部品を、素の要素が出るまで開く。 */
async function open(node: ReactNode): Promise<ReactNode> {
  let current: ReactNode = await node;
  while (isValidElement(current) && typeof current.type === "function" && !KNOWN.has(current.type) && !DROP.has(current.type)) {
    if (current.type === PublicRecordsFailedPage) throw new RecordsUnavailable("records unavailable");
    if (isClientReference(current.type)) throw new Error("md-tree: a client component on a docs page has no Markdown form");
    current = await (current.type as (p: Props) => ReactNode | Promise<ReactNode>)(current.props as Props);
  }
  return current;
}

const KNOWN = new Map<unknown, (props: Props) => Promise<string>>([
  [Link, async (p) => link(p.href, await walk(p.children))],
  [CodeBlock, async (p) => fence(String(p.code))],
  [TableScroll, async (p) => walk(p.children)],
  [
    InstallTabs,
    async (p) =>
      (p.tabs as readonly InstallTab[])
        .map((t) => `\n\n### ${t.label}\n\n${t.intro}${fence(t.code)}${t.link ? link(t.link.href, t.link.label) : ""}\n\n${t.after ?? ""}`)
        .join(""),
  ],
]);

async function walk(input: ReactNode): Promise<string> {
  const node = await open(input);
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number" || typeof node === "bigint") return String(node);
  if (Array.isArray(node)) return (await Promise.all(node.map((n) => walk(n as ReactNode)))).join("");
  if (!isValidElement(node)) return "";
  const { type } = node;
  const props = node.props as Props;
  if (DROP.has(type) || DECORATION.test(String(props.className ?? "")) || props["aria-hidden"] === true || props["aria-hidden"] === "true") return "";
  const known = KNOWN.get(type);
  if (known) return known(props);
  if (type === Fragment) return walk(props.children);
  if (typeof type !== "string") {
    if (isClientReference(type)) throw new Error("md-tree: a client component on a docs page has no Markdown form");
    return walk(props.children);
  }
  if (type in HEADING) return `\n\n${HEADING[type]} ${oneLine(await walk(props.children))}\n\n`;
  if (type === "a") return link(props.href, await walk(props.children));
  if (type === "code") return `\`${await walk(props.children)}\``;
  if (type === "pre") return fence((await walk(props.children)).replace(/^`|`$/g, ""));
  if (type === "ul" || type === "ol") return list(props.children, type === "ol");
  if (type === "table") return table(node);
  if (type === "br") return "\n";
  const inner = await walk(props.children);
  return BLOCK.has(type) ? `\n\n${inner}\n\n` : inner;
}

export async function treeToMarkdown(node: ReactNode): Promise<string> {
  return `${tidy(await walk(node))}\n`;
}
