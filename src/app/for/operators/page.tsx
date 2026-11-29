import type { Metadata } from "next";
import ForAudiencePage from "@/components/for-types/ForAudiencePage";
import { FOR_TYPE_PAGES } from "@/lib/for-types/content";
import { pageMetadata } from "@/lib/seo";

const page = FOR_TYPE_PAGES.operators;

export const metadata: Metadata = pageMetadata({
  title: page.title,
  description: page.description,
  path: page.path,
  perRouteOgImage: true,
});

export default function ForOperatorsPage() {
  return <ForAudiencePage page={page} />;
}