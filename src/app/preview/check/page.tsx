import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { pageMetadata } from "@/lib/seo";
import { PreviewCheckClient } from "@/components/site/verdict/PreviewCheckClient";
import { getPreviewCheckExampleUrl } from "@/lib/verdict/preview-example";
import { previewRouteBlockedInProduction } from "@/lib/verdict/preview-gate";
import { parseHttpsUrlParam } from "@/lib/verdict/preview-api-origin";

export const dynamic = "force-dynamic";

type Props = { searchParams: Promise<{ example?: string }> };

export async function generateMetadata(): Promise<Metadata> {
  if (previewRouteBlockedInProduction()) {
    return pageMetadata({
      title: "Not found",
      description: "This preview page is not published on production.",
      path: "/preview/check",
      noindex: true,
    });
  }
  return pageMetadata({
    title: "Check verdict card preview",
    description: "Preview layout for GET /api/v1/check. Not indexed.",
    path: "/preview/check",
    noindex: true,
  });
}

export default async function PreviewCheckPage({ searchParams }: Props) {
  if (previewRouteBlockedInProduction()) notFound();
  const { example: rawExample } = await searchParams;
  const fromQuery = parseHttpsUrlParam(rawExample);
  const exampleUrl = fromQuery ?? (await getPreviewCheckExampleUrl().catch(() => null));
  return (
    <main className="px-4 pt-8 pb-12 sm:px-6 md:px-8 md:pt-12">
      <h1 className="doc-title">Verdict card · check preview</h1>
      <p className="doc-p mx-auto max-w-[62ch] text-center">
        Same key-less check as the home paste box. This route stays off production until the owner ships it.
      </p>
      <div className="mt-8">
        <PreviewCheckClient exampleUrl={exampleUrl} />
      </div>
    </main>
  );
}