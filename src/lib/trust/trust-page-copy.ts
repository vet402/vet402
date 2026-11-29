// English copy for /trust from U11_TRUST_DRAFT.md (2026-11-29). tests/trust-page.test.ts locks it.
import { methodologyVersionLine } from "@/lib/observatory/methodology-document-version";

const REPO = "https://github.com/vet402/vet402/blob/main";

export const TRUST_PATH = "/trust";

export const TRUST_H1 = "Why you can rely on the vet402 record";

export const TRUST_LEAD =
  "vet402 pays x402 sellers with its own money and publishes what came back. This page lists how the record is made, checked, corrected and licensed. These are measurements, not a guarantee.";

export type TrustSectionLink = { n: number; title: string; body: string; href: string; linkLabel: string };

export const TRUST_SECTION_LINKS: readonly TrustSectionLink[] = [
  {
    n: 1,
    title: "What the numbers mean",
    body: "Every public number has one name, one definition and one API field.",
    href: "/observatory/glossary",
    linkLabel: "Metrics glossary",
  },
  {
    n: 2,
    title: "How a result is measured",
    body: "L0 checks the 402 payment request. L1 pays and re-reads the transfer on chain. L2 checks the shape of what came back.",
    href: "/observatory/methodology",
    linkLabel: "Methodology",
  },
  {
    n: 3,
    title: "How accurate the record is",
    body: "",
    href: "/accuracy",
    linkLabel: "Accuracy ledger",
  },
  {
    n: 4,
    title: "What was corrected",
    body: "Every correction stays public with its date and reason.",
    href: "/corrections",
    linkLabel: "Corrections",
  },
  {
    n: 5,
    title: "How the record is protected from tampering",
    body: "The purchase ledger is a daily hash chain.",
    href: "/integrity",
    linkLabel: "Integrity",
  },
];

export const TRUST_LICENSES_TITLE = "Licenses";

export const TRUST_LICENSE_MIT_HREF = `${REPO}/LICENSE`;
export const TRUST_LICENSE_DATA_HREF = `${REPO}/LICENSE-DATA`;

export const TRUST_NEUTRALITY_TITLE = "Neutrality";
export const TRUST_NEUTRALITY_BULLETS = [
  "Every verdict, every failure and every correction is free and key-less, published at the same time for everyone.",
  "Paid plans sell a higher monthly lookup quota, higher webhook and watchlist caps, and score history. They never sell an answer the public pages lack, or an early look at one.",
  "Sellers cannot pay to be measured, to be measured more often, or to hide a result.",
  `The methodology carries a version number and the date it last changed (${methodologyVersionLine()}).`,
] as const;

export const TRUST_CONTACT_TITLE = "Contact";
export const TRUST_CONTACT_HREF = "/legal/notice#contact";

export const TRUST_METADATA_TITLE = "Why you can rely on the vet402 record";
export const TRUST_METADATA_DESCRIPTION =
  "How the vet402 record is measured, corrected, licensed and kept neutral. Measurements, not a guarantee.";