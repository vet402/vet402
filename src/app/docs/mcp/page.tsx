import type { Metadata } from "next";
import { isRecordsUnread, readRecord } from "@/lib/public/records-read";
import { PublicRecordsFailedPage } from "@/components/site/PublicRecordsFailedPage";
import InstallTabs from "@/components/docs/InstallTabs";
import { MCP_INSTALL_TABS } from "@/lib/docs/mcp-install-tabs";
import Link from "next/link";
import { headers } from "next/headers";
import TrackView from "@/components/site/TrackView";
import CodeBlock from "@/components/docs/CodeBlock";
import DocsToc, { type TocItem } from "@/components/docs/DocsToc";
import { TableScroll } from "@/components/site/TableScroll";
import { WideColumn } from "@/components/site/WideColumn";
import { SITE_URL } from "@/lib/site-url";
import {
  DELIVERY_FEED_LICENSE,
  DELIVERY_FEED_LICENSE_URL,
  DELIVERY_FEED_METHOD_URL,
  DELIVERY_FEED_RATE_PER_MIN,
} from "@/lib/delivery/sellers-feed";
import {
  MCP_DOCS_CONTACT,
  MCP_DOCS_DELIVERED_ONE_LINER,
  MCP_DOCS_FEED_FIELDS,
  MCP_DOCS_FEED_FILTERS,
  MCP_DOCS_FEED_INTRO,
  MCP_DOCS_FEED_STALENESS,
  MCP_DOCS_INTRO,
  mcpDocsTwoUrls,
  MCP_DOCS_PRIVACY,
  MCP_DOCS_PAYMENT_APPROVAL,
} from "@/lib/docs/mcp-page-text";
import { keylessPaymentProofPerMinute } from "@/lib/api/keyless-limits";
import { mcpCheckRateLimitedNextStep } from "@/lib/api/next-step";
import {
  MCP_FIND_PER_MIN,
  MCP_RATE_LIMIT_CODE,
  MCP_SELLER_PER_MIN,
  mcpBucketCapPhrase,
} from "@/lib/mcp/public-limits";
import { mcpToolList, toolDetail } from "@/lib/mcp/tool-list";
import { FULL_ENTRY, PAY_ENTRY } from "@/lib/mcp/entries";
import { toolsListChars } from "@/lib/mcp/entry-handler";
import { DEFAULT_GATEWAY_RATE_PER_MIN } from "@/app/api/mcp/route";
import { CHECK_GITHUB_REPO_PER_MIN } from "@/lib/mcp/check-github-repo";
import { APPROVE_GET_PER_MIN, APPROVE_REQUEST_PER_MIN } from "@/lib/approve/rate-limit";
import { USER_APPROVAL_CAP_PARAM } from "@/lib/approve/user-cap";
import { KEYLESS_DAILY_MCP_LIMIT } from "@/lib/keyless-daily/config";
import { CAPABILITY_TAGS_V1 } from "@/lib/discovery/capability-tags";
import { MCP_DOCS_TOOL_APPROVAL } from "@/lib/docs/mcp-try-in-chat";
import { MCP_TOOLS_NOTE } from "@/lib/docs/safe-pay-details";
import { MCP_CONNECT_STEPS, MCP_READ_ONLY_LINE, MCP_REFUSED_SECTION } from "@/lib/docs/mcp-first-prompts";
import { TryInChat } from "@/components/docs/TryInChat";
import { DOCS_MCP_OG_DESCRIPTION, DOCS_MCP_OG_TITLE } from "@/lib/og/docs-copy";
// Page title: x402 MCP server: check a seller before paying
import { pageMetadata, breadcrumbJsonLd, webApiJsonLd } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import { buildMonth } from "@/lib/build-month";
import QuickStart from "@/components/docs/QuickStart";
import { getObservatoryStatsCached } from "@/lib/observatory/cached-reads";
import { faqPageJsonLd, mcpDocsFaq } from "@/lib/x402/aeo-faqs";

export const metadata: Metadata = pageMetadata({
  title: DOCS_MCP_OG_TITLE,
  description: DOCS_MCP_OG_DESCRIPTION,
  path: "/docs/mcp",
  markdown: true,
  perRouteOgImage: true,
});

const TOC: TocItem[] = [
  { href: "#connect", label: "Connect" },
  { href: "#try-in-chat", label: "Try in chat" },
  { href: "#tools", label: "Tools" },
  { href: "#feed", label: "Delivery feed" },
  { href: "#limits", label: "Limits" },
  { href: "#method", label: "Methodology" },
  { href: "#privacy", label: "Privacy" },
  { href: "#contact", label: "Contact" },
  { href: "#questions", label: "Questions" },
];

const FEED_FIELDS = MCP_DOCS_FEED_FIELDS;

export default async function McpDocsPage() {
  const tools = mcpToolList();
  const twoUrls = mcpDocsTwoUrls(
    { tools: tools.length, chars: await toolsListChars(FULL_ENTRY) },
    { names: mcpToolList(PAY_ENTRY).map((t) => t.name), chars: await toolsListChars(PAY_ENTRY) },
  );
  const hasGateway = tools.some((t) => t.name === "gateway_pay_plan");
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  // 2026-11-30 AI citation (Q5): the answer sentence under the title, FAQPage, and the ledger counts with their read time.
  const statsRead = await readRecord(() => getObservatoryStatsCached());
  if (isRecordsUnread(statsRead)) {
    return <PublicRecordsFailedPage title={DOCS_MCP_OG_TITLE} />;
  }
  const stats = statsRead;
  const faq = mcpDocsFaq(stats?.l1 ?? null, stats?.readAt ?? null);
  const paidCheck = mcpCheckRateLimitedNextStep();
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "API reference", path: "/docs/api" },
    { name: "Hosted MCP", path: "/docs/mcp" },
  ]);
  // 2026-10-31 SEO: the page carried only a BreadcrumbList. Same WebAPI shape as /docs/api, pointing at this page.
  // No documentation: the only reference is this page, which is already url.
  const webApi = webApiJsonLd({
    name: "vet402 hosted MCP server",
    description: DOCS_MCP_OG_DESCRIPTION,
    path: "/docs/mcp",
    documentation: null,
  });

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <TrackView event="docs_mcp_view" />
      <script
        type="application/ld+json"
        nonce={nonce}
        suppressHydrationWarning
        dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }}
      />
      <script
        type="application/ld+json"
        nonce={nonce}
        suppressHydrationWarning
        dangerouslySetInnerHTML={{ __html: safeJsonLd(webApi) }}
      />
      <script
        type="application/ld+json"
        nonce={nonce}
        suppressHydrationWarning
        dangerouslySetInnerHTML={{ __html: safeJsonLd(faqPageJsonLd(faq)) }}
      />

      <DocsToc items={TOC} />
      <WideColumn />
      <article className="sheet sheet-wide mt-6 space-y-6">
        <div>
          <div className="page-meta">
            <div className="page-meta-col">
              <span>Hosted MCP</span>
              <span>Streamable HTTP</span>
              <span>
                Auth: <span className="text-signal">none</span>
              </span>
            </div>
            <div className="page-meta-col">
              <span>vet402</span>
              <span>{buildMonth()}</span>
            </div>
          </div>
          <h1 className="page-title mt-6">{DOCS_MCP_OG_TITLE}</h1>
          <p className="mt-3 text-[0.8125rem] text-brand-lift">
            Text version:{" "}
            <a href="/docs/mcp.md" className="doc-link">
              /docs/mcp.md
            </a>
          </p>
          <p className="mt-3 max-w-[62ch] text-brand">{faq[0].answer}</p>
          <QuickStart />
          <p className="mt-3 max-w-[62ch] text-brand">{MCP_DOCS_INTRO}</p>
        </div>

        <section id="connect" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">Connect</h2>
          <p className="text-[0.8125rem] text-brand">
            Endpoint: <code className="text-brand-deep">https://vet402.com/mcp</code>. Primary tool:{" "}
            <code className="text-brand-deep">check_x402_seller</code> (the GET /api/v1/check answer with a summary first).
          </p>
          <InstallTabs tabs={MCP_INSTALL_TABS} />
          <p className="text-[0.8125rem] text-brand">
            Any MCP client that speaks Streamable HTTP can use the same URL.
          </p>
          <p className="text-[0.8125rem] text-brand">{twoUrls}</p>
          <p className="text-[0.8125rem] text-brand">{MCP_READ_ONLY_LINE}</p>
          <p className="text-[0.8125rem] text-brand">{MCP_TOOLS_NOTE}</p>
          <ol className="list-decimal space-y-1 pl-5 text-[0.8125rem] text-brand">
            {MCP_CONNECT_STEPS.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <p className="text-[0.8125rem] text-brand">{MCP_DOCS_TOOL_APPROVAL}</p>
          <p className="text-[0.8125rem] text-brand">{MCP_REFUSED_SECTION}</p>
        </section>

        <TryInChat />

        <section id="tools" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">Tools</h2>
          <details className="border border-hair bg-paper">
            <summary className="cursor-pointer list-none px-3 py-2 text-[0.8125rem] text-brand-deep [&::-webkit-details-marker]:hidden">
              Tool reference and example call
            </summary>
            <div className="space-y-3 border-t border-hair px-3 py-3">
          <p className="m-0 text-[0.8125rem] text-brand">
            Hosted MCP reads seller delivery history before you pay, searches sellers, reads payment proofs and agent
            attestations, and checks your own listing. Two tools ask a human to approve a payment. Configure the endpoint in{" "}
            <a href="#connect" className="doc-link">
              Connect
            </a>{" "}
            above, then call <code className="text-brand-deep">check_x402_seller</code> from your client.
          </p>
          <p className="m-0 text-[0.8125rem] text-brand">
            Production <code className="text-brand-deep">tools/list</code> returns{" "}
            {tools.length.toString()} tools, in the order below. {tools.filter((t) => t.readOnly).length.toString()} of them are
            read-only. After
            your own wallet has paid, the steps for <code className="text-brand-deep">check_after_payment</code> are on{" "}
            <a href="/docs/after-payment" className="doc-link">
              /docs/after-payment
            </a>
            . vet402 does not refund that payment. The same{" "}
            <code className="text-brand-deep">check_x402_seller</code> answer is available over key-less REST at{" "}
            <code className="text-brand-deep">GET /api/v1/check?url=</code> (see{" "}
            <a href="/docs/api" className="doc-link">
              /docs/api
            </a>
            ). <code className="text-brand-deep">GET /api/v1/diagnose</code> fetches the URL now and checks the format
            of the 402 response. A pass there says nothing about what comes back after payment.
          </p>
          <p className="m-0 text-[0.8125rem] text-brand">{MCP_DOCS_PAYMENT_APPROVAL}</p>
          {tools.map((tool) => (
            <details key={tool.name} className="border border-hair bg-paper">
              <summary className="cursor-pointer list-none px-3 py-2 [&::-webkit-details-marker]:hidden">
                <span className="sub-head">
                  <code className="text-brand-deep">{tool.name}</code>
                  <span className="ml-2 text-[0.8125rem] font-normal text-brand-lift">: {tool.title}{tool.readOnly ? "" : " (not read-only)"}</span>
                </span>
              </summary>
              <p className="border-t border-hair px-3 py-2 text-[0.8125rem] text-brand">{tool.description}</p>
              {toolDetail(tool.name, tool.description) && (
                <p className="border-t border-hair px-3 py-2 text-[0.8125rem] text-brand">{toolDetail(tool.name, tool.description)}</p>
              )}
            </details>
          ))}
          <details className="border border-hair bg-paper">
            <summary className="cursor-pointer list-none px-3 py-2 text-[0.8125rem] text-brand-deep [&::-webkit-details-marker]:hidden">
              Example <code className="text-brand-deep">check_x402_seller</code> request and response
            </summary>
            <div className="space-y-3 border-t border-hair px-3 py-3">
              <CodeBlock
                label="Example check_x402_seller input"
                code={`{
  "url": "https://api.exa.ai/search",
  "method": "POST"
}`}
              />
              <CodeBlock
                label="Example check_x402_seller output (abbreviated)"
                code={`{
  "recommendation": "ALLOW",
  "delivery": { "delivered": 2, "paid_attempts": 3, "window_days": 30 },
  "l1_purchases": [{
    "attempted_at": "2026-10-01T12:00:00Z",
    "network": "eip155:8453",
    "status": "settled",
    "tx_hash": "0x0000000000000000000000000000000000000000000000000000000000000001",
    "explorer_url": "https://basescan.org/tx/0x0000…"
  }],
  "record_url": "https://vet402.com/observatory/e/00000000-0000-0000-0000-000000000001",
  "method_url": "${DELIVERY_FEED_METHOD_URL}"
}`}
              />
            </div>
          </details>
            </div>
          </details>
        </section>

        <section id="feed" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">Delivery feed</h2>
          <p className="text-[0.8125rem] text-brand">{MCP_DOCS_FEED_INTRO}</p>
          <p className="text-[0.8125rem] text-brand">{MCP_DOCS_FEED_STALENESS}</p>
          <details className="border border-hair bg-paper">
            <summary className="cursor-pointer list-none px-3 py-2 text-[0.8125rem] text-brand-deep [&::-webkit-details-marker]:hidden">
              Delivery feed row fields and example curl
            </summary>
            <div className="space-y-3 border-t border-hair px-3 py-3">
          <TableScroll label="Delivery feed row fields">
            <table className="fact-table">
              <caption className="sr-only">Delivery feed columns</caption>
              <thead>
                <tr>
                  <th scope="col">Field</th>
                  <th scope="col">Meaning</th>
                </tr>
              </thead>
              <tbody>
                {FEED_FIELDS.map((f) => (
                  <tr key={f.name}>
                    <td className="font-mono text-brand-deep">{f.name}</td>
                    <td className="text-brand">{f.meaning}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
          <p className="text-[0.8125rem] text-brand">
            License: {DELIVERY_FEED_LICENSE} (
            <Link href={DELIVERY_FEED_LICENSE_URL} className="doc-link">
              {DELIVERY_FEED_LICENSE_URL}
            </Link>
            ). {MCP_DOCS_FEED_FILTERS}
          </p>
          <CodeBlock
            label="Example curl"
            code={`curl -sL '${SITE_URL}/api/v1/delivery/sellers.json?listed_in=bazaar&min_delivered=1'`}
          />
            </div>
          </details>
        </section>

        <section id="pay-with" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">
            <span className="sec-no">§</span>
            <span>Pay with an asset you hold</span>
          </h2>
          <p className="m-0 text-[0.8125rem] text-brand">
            Optional <code className="text-brand-deep">pay_network</code> and{" "}
            <code className="text-brand-deep">pay_asset</code> on <code className="text-brand-deep">find_x402_sellers</code>{" "}
            (and on <code className="text-brand-deep">GET /api/v1/find</code>) leave out sellers whose 402 does not accept
            that chain with that asset. Each seller then carries <code className="text-brand-deep">pay_with</code>: the
            matching accept, a verdict from the vet402 paid tests with that asset in the last 30 days, and a link to
            the latest delivered payment with it. The answer also counts the matching sellers that do not accept that asset on that chain in{" "}
            <code className="text-brand-deep">not_payable</code>. For each use word it reads up to 500 candidates that meet the
            delivered bar. It reads records and makes no payment.
          </p>
        </section>

        <section id="capability-tags" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">
            <span className="sec-no">§</span>
            <span>Capability tags for find_x402_sellers</span>
          </h2>
          <p className="m-0 text-[0.8125rem] text-brand">
            When <code className="text-brand-deep">PROTECT_RANKING_BLEND_ENABLED</code> is true, optional{" "}
            <code className="text-brand-deep">capability_tags</code> on{" "}
            <code className="text-brand-deep">find_x402_sellers</code> accepts up to 5 controlled tags. Unknown tags
            return <code className="text-brand-deep">invalid_capability_tag</code>. Optional{" "}
            <code className="text-brand-deep">protect_supported: true</code> keeps only sellers whose listing host and{" "}
            <code className="text-brand-deep">pay_to</code> both match the signed Protect registry. When the blend flag
            is off, <code className="text-brand-deep">protect_supported: true</code> or a non-empty{" "}
            <code className="text-brand-deep">capability_tags</code> list returns{" "}
            <code className="text-brand-deep">invalid_query</code> with{" "}
            <code className="text-brand-deep">protect_ranking_blend_disabled</code>. Capability tags on a listing come
            from operator-assigned rows, not from the
            URL path.
            When <code className="text-brand-deep">VET402_PROTECT_PAY_FUNNEL_ENABLED</code> and{" "}
            <code className="text-brand-deep">SAFE_PAY_PLAN_PROTECT_ENABLED</code> are both true,{" "}
            <code className="text-brand-deep">check_x402_seller</code> and <code className="text-brand-deep">safe_pay_plan</code>{" "}
            add a machine-readable <code className="text-brand-deep">next_action</code> object. When either flag is off,{" "}
            <code className="text-brand-deep">check_x402_seller</code> keeps the legacy string{" "}
            <code className="text-brand-deep">next_action</code>.{" "}
            <code className="text-brand-deep">find_x402_sellers</code> includes <code className="text-brand-deep">next_action</code>{" "}
            when both flags are true, including calls that omit discovery filters.
          </p>
          <p className="m-0 font-mono text-[0.75rem] text-brand-lift">{CAPABILITY_TAGS_V1.join(", ")}</p>
        </section>

        <section id="limits" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">Limits</h2>
          <p className="text-[0.8125rem] text-brand">
            MCP: {mcpBucketCapPhrase()} per IP for most tools, {MCP_FIND_PER_MIN} per minute for{" "}
            <code className="text-brand-deep">find_x402_sellers</code>, and {MCP_SELLER_PER_MIN} per minute for{" "}
            <code className="text-brand-deep">check_my_x402_endpoint</code>.{" "}
            <code className="text-brand-deep">check_payment_proof</code> shares {keylessPaymentProofPerMinute()} requests a minute per IP with POST /api/v1/payment-proof.{" "}
            <code className="text-brand-deep">check_8004_agent</code> shares 30 requests a minute per IP with GET /api/v1/erc8004/check. The delivery feed allows{" "}
            {DELIVERY_FEED_RATE_PER_MIN} requests per minute per IP.
          </p>
          <p className="text-[0.8125rem] text-brand">
            Per IP and minute, <code className="text-brand-deep">request_payment_approval</code> allows{" "}
            {APPROVE_REQUEST_PER_MIN} calls, <code className="text-brand-deep">get_payment_approval</code>{" "}
            {APPROVE_GET_PER_MIN}, <code className="text-brand-deep">check_github_repo</code> {CHECK_GITHUB_REPO_PER_MIN}
            {hasGateway ? (
              <>
                , and <code className="text-brand-deep">gateway_pay_plan</code> {DEFAULT_GATEWAY_RATE_PER_MIN}
              </>
            ) : null}
            . An approval request is capped at 5 USDC and stays open for 15 minutes. You can lower that cap for your own
            connection with <code className="text-brand-deep">{USER_APPROVAL_CAP_PARAM}</code> in the server URL, for
            example <code className="text-brand-deep">https://vet402.com/mcp?{USER_APPROVAL_CAP_PARAM}=1</code>.
          </p>
          <p className="text-[0.8125rem] text-brand">
            Without an API key, calls to tools other than <code className="text-brand-deep">check_x402_seller</code> count
            toward {KEYLESS_DAILY_MCP_LIMIT} free calls per IP and UTC day.
          </p>
          <p className="text-[0.8125rem] text-brand">
            When MCP returns HTTP 429, the JSON-RPC error code is {MCP_RATE_LIMIT_CODE} with message{" "}
            <code className="text-brand-deep">rate_limited</code>, and data includes retry_after_s. When the tool is{" "}
            <code className="text-brand-deep">check_x402_seller</code> and bucket mcp answers 429, data.message says:{" "}
            {paidCheck.message} data also includes paid_check_url, paid_check_price_usdc ({paidCheck.paid_check_price_usdc}) and
            paid_check_network ({paidCheck.paid_check_network}) for {paidCheck.paid_check_url}. Other tools leave those
            fields off.
          </p>
        </section>

        <section id="method" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">Methodology</h2>
          <p className="text-[0.8125rem] text-brand">
            <Link href={DELIVERY_FEED_METHOD_URL} className="doc-link">
              {DELIVERY_FEED_METHOD_URL}
            </Link>{" "}
            defines the measurements. {MCP_DOCS_DELIVERED_ONE_LINER}
          </p>
        </section>

        <section id="privacy" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">Privacy</h2>
          <p className="text-[0.8125rem] text-brand">
            {MCP_DOCS_PRIVACY}{" "}
            <Link href="/legal/privacy" className="doc-link">
              /legal/privacy
            </Link>
            .
          </p>
        </section>

        <section id="contact" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">Contact</h2>
          <p className="text-[0.8125rem] text-brand">
            <a href={`mailto:${MCP_DOCS_CONTACT}`} className="doc-link">
              {MCP_DOCS_CONTACT}
            </a>
          </p>
        </section>

        <section id="questions" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">Questions</h2>
          <details className="border border-hair bg-paper">
            <summary className="cursor-pointer list-none px-3 py-2 text-[0.8125rem] text-brand-deep [&::-webkit-details-marker]:hidden">
              FAQ ({faq.length})
            </summary>
            <div className="space-y-3 border-t border-hair px-3 py-3">
              {faq.map((f) => (
                <div key={f.question}>
                  <h3 className="text-[0.8125rem] font-semibold text-brand">{f.question}</h3>
                  <p className="text-[0.8125rem] text-brand">{f.answer}</p>
                </div>
              ))}
              <p className="m-0 text-[0.8125rem] text-brand">
                Before paying, the same record is on{" "}
                <Link href="/x402/check-a-seller" className="doc-link">
                  how to check an x402 seller
                </Link>{" "}
                and{" "}
                <Link href="/x402/agent-payment-safety" className="doc-link">
                  how to stop an agent paying a seller that does not deliver
                </Link>
                .
              </p>
            </div>
          </details>
        </section>

        <p className="text-[0.8125rem]">
          <Link href="/docs/api" className="doc-link">
            API reference
          </Link>
        </p>
      </article>
    </main>
  );
}
