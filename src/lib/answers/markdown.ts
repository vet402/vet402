// 記事の .md 版（/blog/<slug>.md）。頁と同じ配列から出す。入口: renderAnswerMarkdown、answerBlocksMarkdown。
import type { BlogPost } from "@/lib/blog";
import { SITE_URL } from "@/lib/site-url";
import type { AnswerBlock } from "./types";

function blockMarkdown(b: AnswerBlock): string {
  switch (b.kind) {
    case "h2":
      return `## ${b.text}`;
    case "p":
      return b.text;
    case "ul":
      return b.items.map((i) => `- ${i}`).join("\n");
    case "ol":
      return b.items.map((s, i) => `${i + 1}. ${s}`).join("\n");
    case "code":
      return ["```" + b.lang, b.code, "```"].join("\n");
    case "table":
      return [b.head, b.head.map(() => "---"), ...b.rows].map((r) => `| ${r.join(" | ")} |`).join("\n");
  }
}

export const answerBlocksMarkdown = (blocks: readonly AnswerBlock[]) => blocks.map(blockMarkdown).join("\n\n");

export function renderAnswerMarkdown(post: BlogPost, blocks: readonly AnswerBlock[]): string {
  const related = (post.related ?? []).map((r) => `- [${r.label}](${SITE_URL}${r.href})`).join("\n");
  return [
    `# ${post.title}`,
    `Published ${post.publishedAt}. Updated ${post.updatedAt}.`,
    answerBlocksMarkdown(blocks),
    ...(post.dataset ? [`Data: [${post.dataset.name}](${post.dataset.url}) (retrieved ${post.dataset.retrievedAt}, CC BY 4.0).`] : []),
    ...(post.sources ? ["## Sources", post.sources.map((s) => `- [${s.label}](${s.url})`).join("\n")] : []),
    ...(related ? ["## Related reading", related] : []),
    `HTML: ${SITE_URL}/blog/${post.slug}`,
  ].join("\n\n");
}
