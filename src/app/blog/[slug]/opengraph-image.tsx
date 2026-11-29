import { getPostBySlug } from "@/lib/blog";
import { buildStaticRouteOg } from "@/lib/og/static-route-og";
import { OG_CONTENT_TYPE, OG_IMAGE_SIZE } from "@/lib/og/fonts";

type Props = { params: Promise<{ slug: string }> };

export default async function Image({ params }: Props) {
  const { slug } = await params;
  const post = getPostBySlug(slug);
  if (!post) {
    throw new Error("post_not_found");
  }
  const title = post.seoTitle ?? post.title;
  const description = post.seoDescription ?? post.description;
  const og = buildStaticRouteOg(title, description);
  return og.Image();
}

export async function generateImageMetadata({ params }: Props) {
  const { slug } = await params;
  const post = getPostBySlug(slug);
  if (!post) return [];
  const title = post.seoTitle ?? post.title;
  const description = post.seoDescription ?? post.description;
  const og = buildStaticRouteOg(title, description);
  return [{ id: slug, alt: og.alt, size: OG_IMAGE_SIZE, contentType: OG_CONTENT_TYPE }];
}