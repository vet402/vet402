import type { Metadata } from "next";
import ForAudiencePage from "@/components/for-types/ForAudiencePage";
import OneClawPaySection from "@/components/for-types/OneClawPaySection";
import PresignLatencySection from "@/components/for-types/PresignLatencySection";
import { FOR_TYPE_PAGES } from "@/lib/for-types/content";
import { pageMetadata } from "@/lib/seo";

const page = FOR_TYPE_PAGES.wallets;

export const metadata: Metadata = pageMetadata({
  title: page.title,
  description: page.description,
  path: page.path,
  perRouteOgImage: true,
});

export default function ForWalletsPage() {
  return (
    <ForAudiencePage page={page}>
      <PresignLatencySection />
      <OneClawPaySection />
    </ForAudiencePage>
  );
}