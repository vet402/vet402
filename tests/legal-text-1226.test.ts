// Approved legal copy (2026-12-26 draft) must appear on public surfaces and old wording must be gone.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { CATALOG_DESCRIPTION, HOST_DESCRIPTION } from "@/lib/billing/seller-plan-core";
import { TRUST_NEUTRALITY_BODY } from "@/lib/trust/trust-page-copy";
import { integrityTermsAt } from "@/lib/integrity/integrity-page-terms";
import { LEGAL_TEXT_INTEGRITY_NO_PAID_RESULTS_EFFECTIVE_MS } from "@/lib/legal/document-dates";

const AFTER_LEGAL_TEXT = new Date(LEGAL_TEXT_INTEGRITY_NO_PAID_RESULTS_EFFECTIVE_MS);
import { FAQS } from "@/components/site/faq-data";
import { SUPPORT_EMAIL } from "@/lib/support";
import { CommercialTransactionsDisclosure } from "@/components/legal/CommercialTransactionsDisclosure";
import { prepaidConfigured } from "@/lib/billing/plans";
import { keylessDailyEnabled } from "@/lib/keyless-daily/config";
import { paidCheckRails } from "@/lib/paid-check/config";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const squash = (s: string) => s.replace(/\s+/g, " ").trim();
const stripTags = (s: string) =>
  squash(
    s
      .replace(/<[^>]+>/g, " ")
      .replace(/\{\s*"[^"]*"\s*\}/g, " ")
      .replace(/\{SUPPORT_EMAIL\}/g, SUPPORT_EMAIL)
      .replace(/&apos;|&#x27;|&#39;/g, "'")
      .replace(/\s+([.,:;])/g, "$1"),
  );

const DRAFT_PARAGRAPHS: { label: string; text: string }[] = [
  {
    label: "Trust Neutrality",
    text:
      "Sellers cannot pay to hide a result, to change a verdict, or to be left out. Any host can be measured without paying. A seller plan buys two things. That host's re-test requests are read first. And while the public record shows no purchase of that host from the last seven days, vet402 queues a paid test of it about once a week. The rules and the way results are published stay the same, and a failed test is published too.",
  },
  {
    label: "Integrity no-paid-results",
    text:
      "No operator gets a different judgment, a suppressed result, or a softer word for the same finding. How often vet402 buys from a host can differ: a seller plan has that host's re-test requests read first and adds the paid test described on the Trust page, and vet402 buys from four hosts at short intervals, as described on the Partners page. None of this changes how any purchase is judged or whether it is published.",
  },
  {
    label: "Partners",
    text:
      "Being a partner does not make vet402 buy from a host more often. A seller plan is open to any host at one price list. With it, vet402 queues a paid test about once a week while the public record shows no purchase of that host from the last seven days. Separately, vet402 buys from four hosts at short intervals. It chose them in August 2026 from third-party demand figures, and none of them paid for it.",
  },
  {
    label: "Pricing A result is not for sale",
    text:
      "Pro and Scale raise the monthly keyed-call cap and the webhook and watchlist caps, and add score history. They do not change how vet402 measures sellers, how often vet402 buys on the public record, or how results are published or corrected. A seller plan is a separate purchase for one host, and it does change how often: that host's re-test requests are read first, and vet402 queues a paid test about once a week while the public record shows no purchase of that host from the last seven days. It does not change the rules, the verdict, or whether a result is published.",
  },
  {
    label: "Terms seller plan section",
    text:
      "Each payment buys one block of 30 days for one host or one Pro key. They do not renew by themselves. What each one includes, its price, payment, when each block starts and refunds are on the Legal Notice. Buying a seller plan does not buy a verdict: the Integrity Terms apply to every host in the same way.",
  },
  {
    label: "Terms section 7 opening",
    text:
      "These terms are an agreement between vet402 and its customer. A customer is the person or business that holds an API key, or that paid vet402 for a seller plan, for Pro, or for a single call, with or without an API key. Nobody else acquires rights under them.",
  },
  {
    label: "Terms section 9 seller plan cap",
    text:
      "For a seller plan, and for a single paid call made without an API key, (a) is counted in the same way: what you paid vet402 for that service in the twelve months before the claim.",
  },
  {
    label: "Protect carve-out",
    text:
      "This describes the checks, the records, and the paid calls. It does not describe vet402 Protect, a separate product in which a payment waits in a smart contract until it is released or returned.",
  },
  {
    label: "Privacy Resend",
    text:
      "vet402 uses Resend to send you the result of a re-test you asked for and questions about that request.",
  },
  {
    label: "Notice seller plan price",
    text:
      "Seller plan: 29, 99 or 299 USDC for 30 days for one host. The price depends on the Base USDC paid to that host in the last 30 days, and the plan page shows the price before you pay.",
  },
  {
    label: "Notice paid calls price",
    text:
      "seller check, 0.002 USDC per call. Seller search, 0.002 USDC per call. RWA facts record, 0.01 USDC per call.",
  },
  {
    label: "Seller plan pay page",
    text: "By paying you agree to the Terms",
  },
];

const SURFACES: { label: string; haystack: () => string | Promise<string> }[] = [
  { label: "trust", haystack: () => read("src/lib/trust/trust-page-copy.ts") + read("src/app/trust/page.tsx") },
  {
    label: "integrity",
    haystack: () =>
      integrityTermsAt(AFTER_LEGAL_TEXT)
        .map((t) => t.text)
        .join(" "),
  },
  { label: "partners", haystack: () => read("src/app/partners/page.tsx") },
  {
    label: "notice",
    // 特商法の英文は CommercialTransactionsDisclosure にあり、同ファイルに JA 定数が共存するため公開の英文は描画結果だけを見る。
    haystack: () => {
      const rails = paidCheckRails();
      const baseOverage = rails.base !== null;
      const solanaOverage = rails.solana !== null;
      const overageOffered = keylessDailyEnabled() && (baseOverage || solanaOverage);
      // 頁のほかの節（関係性など）も今までどおり見る。
      return stripTags(read("src/app/legal/notice/page.tsx")) + " " + stripTags(
        renderToStaticMarkup(
          CommercialTransactionsDisclosure({
            locale: "en",
            prepaidEnabled: prepaidConfigured(),
            overageOffered,
            baseOverage,
            solanaOverage,
            rails,
          }),
        ),
      );
    },
  },
  { label: "terms", haystack: () => stripTags(read("src/app/legal/terms/page.tsx")) },
  { label: "privacy", haystack: () => stripTags(read("src/app/legal/privacy/page.tsx")) },
  {
    label: "pricing",
    haystack: async () => {
      const { PricingPageDetails } = await import("@/components/site/PricingPageDetails");
      return stripTags(renderToStaticMarkup(PricingPageDetails()));
    },
  },
  {
    label: "faq",
    haystack: () => FAQS.find((f) => f.question === "Does vet402 take custody of funds?")!.answer,
  },
  {
    label: "seller-plan-402",
    haystack: () => CATALOG_DESCRIPTION + " " + HOST_DESCRIPTION,
  },
  { label: "seller-plan-pay", haystack: () => stripTags(read("src/components/sellers/SellerPlanBrowserPay.tsx")) },
];

const PARAGRAPH_SURFACE: Record<string, string[]> = {
  "Trust Neutrality": ["trust"],
  "Integrity no-paid-results": ["integrity"],
  Partners: ["partners"],
  "Pricing A result is not for sale": ["pricing"],
  "Terms seller plan section": ["terms"],
  "Terms section 7 opening": ["terms"],
  "Terms section 9 seller plan cap": ["terms"],
  "Protect carve-out": ["terms", "faq"],
  "Privacy Resend": ["privacy"],
  "Notice seller plan price": ["notice"],
  "Notice paid calls price": ["notice"],
  "Seller plan pay page": ["seller-plan-pay"],
};

for (const para of DRAFT_PARAGRAPHS) {
  test(`draft paragraph on surface: ${para.label}`, async () => {
    const needle = squash(para.text);
    const labels = PARAGRAPH_SURFACE[para.label] ?? SURFACES.map((s) => s.label);
    let found = false;
    for (const label of labels) {
      const entry = SURFACES.find((s) => s.label === label);
      assert.ok(entry, label);
      const raw = await entry.haystack();
      const hay = squash(raw);
      if (hay.includes(needle)) found = true;
    }
    assert.ok(found, `${para.label}: paragraph not found on ${labels.join(", ")}`);
  });
}

const RETIRED = [
  "No operator gets a different measurement, a suppressed result",
  "Being measured more often is not favorable treatment and is not for sale either",
  "Measurement is not for sale",
  "Paid tiers raise the monthly keyed-call cap",
  "These terms are an agreement between vet402 and the customer who holds the API key",
  "Partners are told this is not for sale, and being bought from more often is not for sale either",
  "Sellers cannot pay to be measured, to be measured more often, or to hide a result",
];

function walkTextFiles(dir: string, acc: string[]): void {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".git") continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walkTextFiles(p, acc);
    else if (/\.(tsx?|jsx?|md|txt|yaml|json)$/.test(name)) acc.push(p);
  }
}

test("retired legal wording is absent from src, public, and docs/openapi.yaml", () => {
  const files: string[] = [];
  walkTextFiles(join(ROOT, "src"), files);
  walkTextFiles(join(ROOT, "public"), files);
  files.push(join(ROOT, "docs/openapi.yaml"));
  const legacyGate = join(ROOT, "src/lib/integrity/integrity-page-terms.ts");
  const scanFiles = files.filter((f) => f !== legacyGate);
  const corpus = scanFiles.map((f) => readFileSync(f, "utf8")).join("\n");
  for (const bad of RETIRED) {
    assert.doesNotMatch(corpus, new RegExp(bad.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
});

const EXACT_PHRASES: Record<string, string[]> = {
  notice: [
    "Pro paid in USDC: 49 USDC for 30 days.",
    "neither renews by itself, so there is nothing to cancel.",
    "the dates of every other block stay as they are.",
    "vet402 returns each extra payment and takes back its block of 30 days.",
    "with any fraction below 0.000001 USDC dropped.",
    "sends the refund within 14 days of your email, in USDC on Base, to the wallet that paid.",
    "send the same signed request again: it returns the answer and is not charged a second time.",
    "email support@vet402.com with the transaction signature, and vet402 returns the payment.",
  ],
  privacy: [
    "Each copy is deleted once it is 35 days old.",
    "Each copy is deleted after 7 days.",
    "The daily encrypted copy for iCloud is made on the operator's computer in Japan, which does not keep the key that opens it.",
    "up to 7 days in the copy kept at GitHub and up to 35 days in the copy kept in iCloud.",
    "It does not contain the rows of visit or login sessions, IP rate limits, keyless-usage marks, or measurement records (the public ledger).",
  ],
  "seller-plan-pay": ["Price, start date and refunds are on the Legal Notice."],
};

for (const [label, phrases] of Object.entries(EXACT_PHRASES)) {
  test(`refund, copy and period wording on surface: ${label}`, async () => {
    const hay = squash(await SURFACES.find((s) => s.label === label)!.haystack());
    for (const p of phrases) assert.ok(hay.includes(p), `${label}: ${p}`);
  });
}

test("the integrity item keeps its earlier wording until the switch, and only then", () => {
  const at = (ms: number) => integrityTermsAt(new Date(ms)).find((t) => t.id === "no-paid-results")!.text;
  const ms = LEGAL_TEXT_INTEGRITY_NO_PAID_RESULTS_EFFECTIVE_MS;
  assert.equal(
    at(ms - 1),
    "No operator gets a different measurement, a suppressed result, or a softer word for the same finding. Partners are told this is not for sale, and being bought from more often is not for sale either. A decision is computed from the recorded measurements and the published rules.",
  );
  assert.equal(at(ms), DRAFT_PARAGRAPHS.find((p) => p.label === "Integrity no-paid-results")!.text);
});

test("seller plan 402 description links to Terms and Refunds", () => {
  assert.match(CATALOG_DESCRIPTION, /Terms: https:\/\/vet402\.com\/legal\/terms/);
  assert.match(CATALOG_DESCRIPTION, /Refunds: https:\/\/vet402\.com\/legal\/notice/);
  assert.match(HOST_DESCRIPTION, /Terms: https:\/\/vet402\.com\/legal\/terms/);
  for (const d of [CATALOG_DESCRIPTION, HOST_DESCRIPTION]) {
    assert.ok(d.endsWith(" Terms: https://vet402.com/legal/terms. Refunds: https://vet402.com/legal/notice."), d);
    assert.doesNotMatch(d, /\.\./);
  }
});

test("trust copy exports the neutrality body constant", () => {
  assert.equal(TRUST_NEUTRALITY_BODY, DRAFT_PARAGRAPHS.find((p) => p.label === "Trust Neutrality")!.text);
});