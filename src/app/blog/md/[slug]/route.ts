// /blog/<slug>.md の実体（next.config.ts の rewrites）。表とコードの載る記事だけに在る。頁と同じ配列から出す。
import { readAnswerArticle } from "@/lib/answers/body";
import { renderAnswerMarkdown } from "@/lib/answers/markdown";
import { getPostBySlug } from "@/lib/blog";
import { markdownResponse } from "@/lib/markdown/response";
import { PUBLIC_READ_REVALIDATE } from "@/lib/observatory/public-read-revalidate";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const post = getPostBySlug((await params).slug);
  const article = post ? await readAnswerArticle(post.slug) : null;
  if (!post || !article) return new Response("Not found\n", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const res = markdownResponse(renderAnswerMarkdown(post, article.blocks), PUBLIC_READ_REVALIDATE, `/blog/${post.slug}`);
  // 数字の無い版を写しに残さない。
  if (article.unread) res.headers.set("Cache-Control", "no-store");
  return res;
}
