import type { CSSProperties } from "react";
import { ImageResponse } from "next/og";
import { OG_CONTENT_TYPE, OG_IMAGE_SIZE, ogImageFonts } from "@/lib/og/fonts";

/** Strip layout / OG suffix so the PNG title is not doubled with vet402.com on the card. */
export function normalizeOgTitle(title: string): string {
  return sanitizeOgPublicText(title.replace(/\s*\|\s*vet402\s*$/i, "").trim());
}

/** OG PNG text: no em dash or semicolon (public copy rule U8a), even when the page title still has them. */
export function sanitizeOgPublicText(text: string): string {
  return text.replace(/[—–]/g, " - ").replace(/;/g, ",").trim();
}

export type OgCardInput = {
  /** Page title only (no site suffix). */
  title: string;
  /** One line under the title. */
  description: string;
  /** og:image:alt */
  alt: string;
};

const FORBIDDEN_OG_WORDS = /\b(certified|guaranteed|safe|verified safe)\b/i;

export function assertOgCopyAllowed(text: string): void {
  if (FORBIDDEN_OG_WORDS.test(text)) {
    throw new Error(`OG copy contains a forbidden word: ${text}`);
  }
  if (/\b(we|our|us)\b/i.test(text)) {
    throw new Error(`OG copy must not use first-person plural: ${text}`);
  }
  if (/[;—–]/.test(text)) {
    throw new Error(`OG copy must not use em-dash or semicolon: ${text}`);
  }
}

/** Thin grey graph-paper grid on white (home LP texture, line form). */
function graphPaperStyle(): CSSProperties {
  return {
    backgroundColor: "#ffffff",
    backgroundImage:
      "linear-gradient(to right, #ededed 1px, transparent 1px), linear-gradient(to bottom, #ededed 1px, transparent 1px)",
    backgroundSize: "28px 28px",
  };
}

function Wordmark() {
  return (
    <div style={{ display: "flex", fontFamily: "Inter", fontSize: 28, letterSpacing: "-0.02em", color: "#000000" }}>
      <span style={{ fontWeight: 400 }}>vet</span>
      <span style={{ fontWeight: 600 }}>402</span>
    </div>
  );
}

export function OgCard({ title, description }: Pick<OgCardInput, "title" | "description">) {
  return (
    <div
      style={{
        ...graphPaperStyle(),
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: "56px 64px",
        color: "#000000",
        fontFamily: "Inter",
      }}
    >
      <Wordmark />
      <div style={{ display: "flex", flexDirection: "column", gap: 20, maxWidth: 1000 }}>
        <div
          style={{
            fontSize: title.length > 72 ? 44 : title.length > 48 ? 52 : 58,
            fontWeight: 600,
            lineHeight: 1.15,
            letterSpacing: "-0.02em",
            color: "#000000",
          }}
        >
          {title}
        </div>
        <div style={{ fontSize: 26, fontWeight: 400, lineHeight: 1.45, color: "#333333", maxWidth: 980 }}>{description}</div>
      </div>
      <div style={{ fontSize: 22, fontWeight: 400, color: "#6e6e6e", fontFamily: "Inter" }}>vet402.com</div>
    </div>
  );
}

export function renderOgImage(input: OgCardInput) {
  const title = sanitizeOgPublicText(input.title);
  const description = sanitizeOgPublicText(input.description);
  const alt = sanitizeOgPublicText(input.alt);
  assertOgCopyAllowed(`${title} ${description} ${alt}`);
  return new ImageResponse(<OgCard title={title} description={description} />, {
    ...OG_IMAGE_SIZE,
    fonts: ogImageFonts,
  });
}

export function ogRouteExports(alt: string) {
  return {
    alt,
    size: OG_IMAGE_SIZE,
    contentType: OG_CONTENT_TYPE,
  };
}